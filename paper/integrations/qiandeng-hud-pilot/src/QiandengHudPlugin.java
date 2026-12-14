package org.qiandengji.hudpilot;

import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Executors;
import net.kyori.adventure.bossbar.BossBar;
import net.kyori.adventure.key.Key;
import net.kyori.adventure.resource.ResourcePackInfo;
import net.kyori.adventure.resource.ResourcePackRequest;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.Bukkit;
import org.bukkit.Color;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.attribute.Attribute;
import org.bukkit.command.Command;
import org.bukkit.command.CommandSender;
import org.bukkit.command.PluginCommand;
import org.bukkit.entity.Display;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Interaction;
import org.bukkit.entity.ItemDisplay;
import org.bukkit.entity.Player;
import org.bukkit.entity.TextDisplay;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.player.PlayerResourcePackStatusEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryHolder;
import org.bukkit.inventory.ItemFlag;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.ItemMeta;
import org.bukkit.persistence.PersistentDataContainer;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.plugin.java.JavaPlugin;
import org.bukkit.scheduler.BukkitTask;
import org.bukkit.util.Transformation;
import org.joml.AxisAngle4f;
import org.joml.Vector3f;

/**
 * Pure Paper 1.21.1 SAO-style Frosted Glass HUD, 3-Column Character Menu,
 * 3D Floating Hologram Terminal, and Integrated Combat HUD Controller.
 */
public final class QiandengHudPlugin extends JavaPlugin implements Listener {
    private static final Key HUD_FONT = Key.key("minecraft", "hud");
    private static final Key SPACE_FONT = Key.key("minecraft", "space");
    private static final TextColor C_HUD_IMG = TextColor.color(0xFCFAF8);
    private static final TextColor C_HUD_WHITE = TextColor.color(0xF8FCF4);
    private static final TextColor C_HUD_ACCENT = TextColor.color(0xF4F8FC);
    private static final TextColor C_BAR_IMG = TextColor.color(0xFCF4F8);
    private static final TextColor C_AB_GOLD = TextColor.color(0xFCF8F4);
    private static final TextColor C_AB_WHITE = TextColor.color(0xF4FCF8);
    private static final TextColor C_GUI_IMG = TextColor.color(0xF8F4FC);
    private static final TextColor C_TGT_IMG = TextColor.color(0xF0FAF8);
    private static final TextColor C_TGT_WHITE = TextColor.color(0xF0FCF4);
    private static final TextColor C_TGT_ACCENT = TextColor.color(0xF0F4FC);
    private static final String CH_SET =
            "0123456789/ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz:.- ";

    private enum HudDemo { GREEN, YELLOW, RED }
    private enum HudStyle { CORNER, FALLBACK }
    private enum MenuTab { PROFILE, MAID, COMPASS }

    private enum Blessing {
        MINE("星矿赐福", "采矿双倍暴击 +15%", '\uE300'),
        FISH("溪风赐福", "钓鱼稀有与大尺寸 +15%", '\uE308'),
        FEATHER("轻羽赐福", "野外移速 +8% · 跃云就绪", '\uE30A'),
        BLADE("锋芒赐福", "巡逻怪与微事件掉率 +15%", '\uE30C');

        final String title;
        final String bonus;
        final char pillChar;

        Blessing(String title, String bonus, char pillChar) {
            this.title = title;
            this.bonus = bonus;
            this.pillChar = pillChar;
        }

        Blessing next() {
            Blessing[] vals = values();
            return vals[(ordinal() + 1) % vals.length];
        }
    }

    private enum MicroEvent {
        NONE("无", '\0'),
        METEOR("星辉陨落 · 晶矿谷", '\uE30E'),
        ELITE("游荡精英 · 暮光林地", '\uE310');

        final String label;
        final char pillChar;

        MicroEvent(String label, char pillChar) {
            this.label = label;
            this.pillChar = pillChar;
        }
    }

    private enum MaidStrategy {
        GUARD_COUNTER("GUARD_COUNTER", "守位反击"),
        AGGRESSIVE_CHASE("AGGRESSIVE_CHASE", "主动强攻"),
        KITE_RANGED("KITE_RANGED", "风筝拉扯"),
        FLANK_BURST("FLANK_BURST", "游走突袭");

        final String code;
        final String cnName;

        MaidStrategy(String code, String cnName) {
            this.code = code;
            this.cnName = cnName;
        }

        MaidStrategy next() {
            MaidStrategy[] vals = values();
            return vals[(ordinal() + 1) % vals.length];
        }
    }

    private static final class PlayerState {
        HudDemo demo = HudDemo.GREEN;
        HudStyle style = HudStyle.CORNER;
        boolean liveMode = true;
        boolean holoMaidTab = false;
        Blessing blessing = Blessing.MINE;
        MicroEvent microEvent = MicroEvent.NONE;
        MaidStrategy maidStrategy = MaidStrategy.GUARD_COUNTER;
        int dailyEnergy = 120;
        int commissionsDone = 1;
        int coins = 100;
        int tokens = 0;
        int ftueDummyHits = 0;
        BossBar bossBar;
        BossBar targetBossBar;
        boolean targetBarShown = false;
        final List<Entity> holoEntities = new ArrayList<>();
        TextDisplay holoScreenEntity;
        final Map<UUID, String> holoButtons = new LinkedHashMap<>();
        BukkitTask holoTask;
    }

    private final Map<UUID, PlayerState> states = new LinkedHashMap<>();
    private HttpServer httpServer;
    private byte[] packBytes;
    private String packSha1Hex;
    private boolean autoPushPack;
    private PacketBridge packetBridge;
    private CombatEngine combatEngine;
    private HubConfig hubConfig;
    private ContentRegistry contentRegistry;
    private HubStore hubStore;
    private SafeDeliveryService safeDelivery;
    private CloudMcpServer cloudMcpServer;
    private MyCliCommand myCliCommand;
    private HubWorldController hubWorld;
    private HubGameplayMenus gameplayMenus;

    @Override
    public void onEnable() {
        // This single-world entry point is only for standalone development of the original Pilot.
        if (!Boolean.getBoolean("qiandeng.pilot.standalone")
                || Bukkit.getPluginManager().getPlugin("QidengAccess") != null
                || Bukkit.getPluginManager().getPlugin("QidengSky") != null) {
            getLogger().severe("Use QidengSky on the shared 26.3 server. Standalone Pilot disabled.");
            Bukkit.getPluginManager().disablePlugin(this);
            return;
        }
        hubConfig = new HubConfig(this);
        contentRegistry = new ContentRegistry(this);
        getLogger().info("ContentRegistry loaded " + contentRegistry.summaryCounts());
        String defaultPush = String.valueOf(hubConfig.resourcePackAutoPush());
        autoPushPack = !"false".equalsIgnoreCase(System.getProperty("qiandeng.hud.autopush", defaultPush));
        try {
            packBytes = loadPackBytes();
            packSha1Hex = sha1Hex(packBytes);
            if (autoPushPack) startPackHttpServer();
        } catch (Exception ex) {
            getLogger().warning("Resource pack HTTP server disabled: " + ex.getMessage());
        }

        try {
            hubStore = new HubStore(getDataFolder().toPath().resolve("cloud-city.db"));
            getLogger().info("HubStore SQLite WAL initialized at " + hubStore.getDbPath());
        } catch (Exception ex) {
            throw new IllegalStateException("Failed to initialize HubStore SQLite database", ex);
        }

        packetBridge = new PacketBridge(this);
        packetBridge.register();

        combatEngine = new CombatEngine(this, packetBridge, () -> {
            for (Player p : Bukkit.getOnlinePlayers()) {
                renderPlayerHud(p);
            }
        });
        combatEngine.setDamageHook((attacker, damage, isDummy) -> {
            if (!isDummy || hubStore == null) return;
            PlayerState st = states.computeIfAbsent(attacker.getUniqueId(), k -> new PlayerState());
            int dmgInt = Math.max(1, (int) Math.round(damage));
            boolean commDone = hubStore.recordCommissionProgress(attacker.getUniqueId(), "m1_arena_dummy", dmgInt);
            if (commDone) {
                attacker.sendMessage(Component.text(
                        "✦ 今日委托「每日试刀校验」已达成！前往东商铺找米娅或从罗盘提交领奖。",
                        NamedTextColor.GOLD));
            }
            HubStore.PlayerProfile prof = hubStore.getProfile(attacker.getUniqueId());
            if (prof != null && prof.ftueStep() == 1) {
                st.ftueDummyHits++;
                if (st.ftueDummyHits >= 3) {
                    st.ftueDummyHits = 0;
                    hubStore.setFtueStep(attacker.getUniqueId(), 2);
                    attacker.sendMessage(Component.text(
                            "✦ 试刀完成！前往西南观瀑亭 (-63, 97, 22) 观星祈愿，或跃下云海体验星风安返广场。",
                            NamedTextColor.AQUA));
                }
            }
            syncStateFromStore(attacker, st);
        });

        safeDelivery = new SafeDeliveryService(this, hubStore, hubConfig, this::refreshPlayerFromStore);
        myCliCommand = new MyCliCommand(hubStore, hubConfig, contentRegistry);
        hubWorld = new HubWorldController(this, hubConfig, contentRegistry, hubStore, safeDelivery, combatEngine);
        gameplayMenus = new HubGameplayMenus(this, hubConfig, contentRegistry, hubStore, safeDelivery, combatEngine, hubWorld);
        hubWorld.setGameplayMenus(gameplayMenus);
        combatEngine.setContentRegistry(contentRegistry);

        if (hubConfig.mcpEnabled()) {
            try {
                cloudMcpServer = new CloudMcpServer(
                        hubStore,
                        contentRegistry,
                        safeDelivery.getPairingAuth(),
                        new CloudMcpServer.MainThreadRunner() {
                            @Override
                            public <T> T callSync(java.util.concurrent.Callable<T> task) throws Exception {
                                if (Bukkit.isPrimaryThread()) {
                                    return task.call();
                                }
                                return Bukkit.getScheduler().callSyncMethod(QiandengHudPlugin.this, task)
                                        .get(3, java.util.concurrent.TimeUnit.SECONDS);
                            }
                        },
                        (uid, msg) -> Bukkit.getScheduler().runTask(this, () -> {
                            Player target = Bukkit.getPlayer(uid);
                            if (target != null && target.isOnline()) {
                                target.sendMessage(Component.text(msg, NamedTextColor.LIGHT_PURPLE));
                                target.playSound(target.getLocation(), Sound.BLOCK_AMETHYST_BLOCK_RESONATE, 0.8f, 1.4f);
                            }
                        }),
                        hubConfig.mcpBindHost(),
                        hubConfig.mcpPort(),
                        hubConfig.mcpPublicUrl(),
                        hubConfig.serverVersion()
                );
                getLogger().info("CloudMcpServer listening on " + hubConfig.mcpBindHost() + ":" + cloudMcpServer.getBoundPort());
            } catch (Exception ex) {
                getLogger().warning("CloudMcpServer disabled: " + ex.getMessage());
            }
        }

        getServer().getPluginManager().registerEvents(this, this);
        getServer().getPluginManager().registerEvents(combatEngine, this);
        getServer().getPluginManager().registerEvents(safeDelivery, this);
        getServer().getPluginManager().registerEvents(hubWorld, this);
        getServer().getPluginManager().registerEvents(gameplayMenus, this);

        PluginCommand combatCmd = getCommand("combat");
        if (combatCmd != null) {
            combatCmd.setExecutor(combatEngine);
            combatCmd.setTabCompleter(combatEngine);
        }
        PluginCommand spawnCmd = getCommand("spawn");
        if (spawnCmd != null) {
            spawnCmd.setExecutor(hubWorld);
            spawnCmd.setTabCompleter(hubWorld);
        }
        PluginCommand hubCmd = getCommand("hub");
        if (hubCmd != null) {
            hubCmd.setExecutor(hubWorld);
            hubCmd.setTabCompleter(hubWorld);
        }
        PluginCommand inboxCmd = getCommand("inbox");
        if (inboxCmd != null) {
            inboxCmd.setExecutor(safeDelivery);
            inboxCmd.setTabCompleter(safeDelivery);
        }
        PluginCommand recycleCmd = getCommand("recycle");
        if (recycleCmd != null) {
            recycleCmd.setExecutor(safeDelivery);
            recycleCmd.setTabCompleter(safeDelivery);
        }
        PluginCommand mycliCmd = getCommand("mycli");
        if (mycliCmd != null) {
            mycliCmd.setExecutor(myCliCommand);
            mycliCmd.setTabCompleter(myCliCommand);
        }

        hubWorld.initializeWorld();

        for (Player player : Bukkit.getOnlinePlayers()) {
            initPlayer(player);
        }
        Bukkit.getScheduler().runTaskTimer(this, () -> {
            for (Player player : Bukkit.getOnlinePlayers()) {
                combatEngine.tickPlayer(player);
                renderPlayerHud(player);
            }
        }, 4L, 4L);

        boolean mmLoaded = Bukkit.getPluginManager().isPluginEnabled("MythicMobs");
        getLogger().info("QiandengHudPilot enabled (autopush=" + autoPushPack
                + ", packKB=" + (packBytes == null ? 0 : packBytes.length / 1024)
                + ", packetBridgeActive=" + packetBridge.isActive()
                + ", mythicMobsDetected=" + mmLoaded + ")");
    }

    @Override
    public void onDisable() {
        if (hubWorld != null) {
            hubWorld.cleanupLandmarks();
        }
        if (gameplayMenus != null) {
            gameplayMenus.cleanupAll();
        }
        if (combatEngine != null) {
            combatEngine.cleanupAll();
        }
        if (packetBridge != null) {
            packetBridge.unregister();
        }
        if (cloudMcpServer != null) {
            cloudMcpServer.close();
            cloudMcpServer = null;
        }
        if (hubStore != null) {
            hubStore.flushAndClose();
        }
        for (Player player : Bukkit.getOnlinePlayers()) {
            PlayerState st = states.remove(player.getUniqueId());
            if (st != null) {
                if (st.bossBar != null) {
                    player.hideBossBar(st.bossBar);
                }
                if (st.targetBossBar != null && st.targetBarShown) {
                    player.hideBossBar(st.targetBossBar);
                    st.targetBarShown = false;
                }
                clearHolo(st);
            }
        }
        if (httpServer != null) {
            httpServer.stop(0);
        }
    }

    private byte[] loadPackBytes() throws IOException {
        Path external = getDataFolder().toPath().resolve("qiandeng-hud.zip");
        if (Files.isRegularFile(external)) {
            return Files.readAllBytes(external);
        }
        try (InputStream in = getResource("qiandeng-hud.zip")) {
            if (in == null) {
                throw new IOException("qiandeng-hud.zip missing in jar and plugin data folder");
            }
            return in.readAllBytes();
        }
    }

    private void startPackHttpServer() throws IOException {
        if (packBytes == null) return;
        String bindHost = hubConfig != null ? hubConfig.resourcePackBindHost() : "127.0.0.1";
        int port = hubConfig != null ? hubConfig.resourcePackPort() : 25974;
        httpServer = HttpServer.create(new InetSocketAddress(bindHost, port), 0);
        httpServer.createContext("/qiandeng-hud.zip", exchange -> {
            if (!"GET".equalsIgnoreCase(exchange.getRequestMethod())) {
                exchange.sendResponseHeaders(405, -1);
                exchange.close();
                return;
            }
            exchange.getResponseHeaders().add("Content-Type", "application/zip");
            exchange.sendResponseHeaders(200, packBytes.length);
            try (OutputStream os = exchange.getResponseBody()) {
                os.write(packBytes);
            }
        });
        httpServer.setExecutor(Executors.newSingleThreadExecutor());
        httpServer.start();
    }

    private static String sha1Hex(byte[] data) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-1");
        StringBuilder sb = new StringBuilder();
        for (byte b : md.digest(data)) {
            sb.append(String.format("%02x", b & 0xFF));
        }
        return sb.toString();
    }

    private void pushResourcePack(Player player) {
        if (packBytes == null || httpServer == null) {
            player.sendMessage(Component.text("资源包 HTTP 服务未就绪。", NamedTextColor.RED));
            return;
        }
        String customUrl = hubConfig != null ? hubConfig.resourcePackPublicUrl() : "";
        String packUrl = (customUrl != null && !customUrl.isBlank())
                ? customUrl
                : ("http://" + (hubConfig != null ? hubConfig.resourcePackBindHost() : "127.0.0.1")
                + ":" + (hubConfig != null ? hubConfig.resourcePackPort() : 25974) + "/qiandeng-hud.zip");
        ResourcePackInfo info = ResourcePackInfo.resourcePackInfo()
                .id(UUID.nameUUIDFromBytes(("qiandeng-hud-" + packSha1Hex).getBytes()))
                .uri(java.net.URI.create(packUrl))
                .hash(packSha1Hex)
                .build();
        player.sendResourcePacks(ResourcePackRequest.resourcePackRequest()
                .packs(info)
                .prompt(Component.text("《栖灯云城》星轨魔导 × 星穹清辉纯界面与 3D 特效包（< 400 KB，零 Mod）", NamedTextColor.AQUA))
                .required(false)
                .build());
    }

    public void setLiveMode(Player player, boolean live) {
        PlayerState st = states.computeIfAbsent(player.getUniqueId(), k -> new PlayerState());
        st.liveMode = live;
        renderPlayerHud(player);
    }

    private static boolean isBedrockPlayer(Player player) {
        try {
            Class<?> fgClass = Class.forName("org.geysermc.floodgate.api.FloodgateApi");
            Object api = fgClass.getMethod("getInstance").invoke(null);
            Object res = fgClass.getMethod("isFloodgatePlayer", UUID.class).invoke(api, player.getUniqueId());
            if (Boolean.TRUE.equals(res)) return true;
        } catch (Throwable ignored) {}
        if (player.getUniqueId().version() == 0) return true;
        return player.getName().startsWith(".");
    }

    private void initPlayer(Player player) {
        PlayerState st = states.computeIfAbsent(player.getUniqueId(), k -> new PlayerState());
        if (st.bossBar == null) {
            st.bossBar = BossBar.bossBar(Component.empty(), 1.0f, BossBar.Color.WHITE, BossBar.Overlay.PROGRESS);
        }
        HubStore.PlayerProfile prof = null;
        if (hubStore != null) {
            prof = hubStore.loadOrCreate(player.getUniqueId(), player.getName());
            syncStateFromStore(player, st);
            if (combatEngine != null) {
                try {
                    combatEngine.setVfxMode(player, CombatEngine.VfxMode.valueOf(prof.vfxMode()));
                } catch (IllegalArgumentException ignored) {}
            }
        }
        if (isBedrockPlayer(player)) {
            st.style = HudStyle.FALLBACK;
            if (combatEngine != null) {
                combatEngine.setVfxMode(player, CombatEngine.VfxMode.COMPACT);
            }
        }
        player.showBossBar(st.bossBar);
        renderPlayerHud(player);
        if (hubWorld != null && prof != null) {
            hubWorld.onPlayerEnterHub(player, prof);
        }
        if (autoPushPack && !isBedrockPlayer(player)) {
            Bukkit.getScheduler().runTaskLater(this, () -> {
                if (player.isOnline()) pushResourcePack(player);
            }, 20L);
        }
    }

    public ContentRegistry getContentRegistry() {
        return contentRegistry;
    }

    public CloudMcpServer getCloudMcpServer() {
        return cloudMcpServer;
    }

    public void reloadAllConfigs() {
        if (hubConfig != null) hubConfig.reload();
        if (contentRegistry != null) contentRegistry.reload();
        if (hubWorld != null) hubWorld.spawnHubLandmarks();
    }

    public boolean confirmMcpProposal(Player player) {
        if (cloudMcpServer == null) {
            player.sendMessage(Component.text("MCP 桥接服务未启用。", NamedTextColor.GRAY));
            return false;
        }
        CloudMcpServer.PendingProposal prop = cloudMcpServer.getPendingProposal(player.getUniqueId());
        CloudMcpServer.ProposalConfirmStatus status = cloudMcpServer.confirmPendingProposal(player.getUniqueId());
        switch (status) {
            case CONFIRMED -> {
                refreshPlayerFromStore(player);
                player.playSound(player.getLocation(), Sound.BLOCK_AMETHYST_BLOCK_RESONATE, 0.85f, 1.45f);
                String strat = prop != null ? prop.strategy() : "已更新";
                player.sendMessage(Component.text("✦ 已确认并应用 MCP 女仆策略提议: " + strat, NamedTextColor.GREEN));
                return true;
            }
            case EXPIRED -> {
                player.sendMessage(Component.text("该 MCP 策略提议已超过 5 分钟有效期，请重新发起。", NamedTextColor.YELLOW));
                return false;
            }
            case REVISION_CONFLICT -> {
                player.sendMessage(Component.text("女仆策略修订版本号已变化，本次提议已作废以避免覆盖。", NamedTextColor.RED));
                return false;
            }
            case NO_PENDING -> {
                player.sendMessage(Component.text("当前没有待确认的 MCP 策略提议。", NamedTextColor.GRAY));
                return false;
            }
        }
        return false;
    }

    public void refreshPlayerFromStore(Player player) {
        PlayerState st = states.computeIfAbsent(player.getUniqueId(), k -> new PlayerState());
        syncStateFromStore(player, st);
        renderPlayerHud(player);
    }

    public void openCompassMenu(Player player) {
        openGlassMenu(player, MenuTab.COMPASS);
    }

    public void openProfileMenu(Player player) {
        openGlassMenu(player, MenuTab.PROFILE);
    }

    private void syncStateFromStore(Player player, PlayerState st) {
        if (hubStore == null) return;
        HubStore.PlayerProfile p = hubStore.getProfile(player.getUniqueId());
        if (p == null) {
            p = hubStore.loadOrCreate(player.getUniqueId(), player.getName());
        }
        st.dailyEnergy = p.dailyEnergy();
        st.commissionsDone = hubStore.getClaimedCount(player.getUniqueId());
        st.coins = p.coins();
        st.tokens = p.tokens();
        st.blessing = parseBlessing(p.blessing());
        st.maidStrategy = parseMaidStrategy(p.maidStrategy());
        if (!isBedrockPlayer(player)) {
            st.style = "FALLBACK".equalsIgnoreCase(p.hudStyle()) ? HudStyle.FALLBACK : HudStyle.CORNER;
        }
    }

    private static Blessing parseBlessing(String code) {
        try {
            return Blessing.valueOf(code.toUpperCase(Locale.ROOT));
        } catch (Exception ignored) {
            return Blessing.MINE;
        }
    }

    private static MaidStrategy parseMaidStrategy(String code) {
        try {
            return MaidStrategy.valueOf(code.toUpperCase(Locale.ROOT));
        } catch (Exception ignored) {
            return MaidStrategy.GUARD_COUNTER;
        }
    }

    private void persistSettings(Player player, PlayerState st) {
        if (hubStore == null) return;
        HubStore.PlayerProfile p = hubStore.getProfile(player.getUniqueId());
        boolean noSkydive = p != null && p.noSkydive();
        String vfxName = combatEngine != null ? combatEngine.getVfxMode(player).name() : "SERENE";
        hubStore.updateSettings(player.getUniqueId(), st.style.name(), vfxName, st.maidStrategy.code, noSkydive);
    }

    @EventHandler
    public void onPackStatus(PlayerResourcePackStatusEvent event) {
        Player player = event.getPlayer();
        PlayerState st = states.computeIfAbsent(player.getUniqueId(), k -> new PlayerState());
        switch (event.getStatus()) {
            case DECLINED, FAILED_DOWNLOAD, INVALID_URL, FAILED_RELOAD, DISCARDED -> {
                st.style = HudStyle.FALLBACK;
                persistSettings(player, st);
                renderPlayerHud(player);
                player.sendMessage(Component.text("未加载界面资源包，已自动切换至原版兼容 HUD。", NamedTextColor.GRAY));
            }
            case SUCCESSFULLY_LOADED -> {
                if (!isBedrockPlayer(player)) {
                    st.style = HudStyle.CORNER;
                    persistSettings(player, st);
                    renderPlayerHud(player);
                }
            }
            default -> {}
        }
    }

    @EventHandler
    public void onJoin(PlayerJoinEvent event) {
        initPlayer(event.getPlayer());
    }

    @EventHandler
    public void onQuit(PlayerQuitEvent event) {
        PlayerState st = states.remove(event.getPlayer().getUniqueId());
        if (st != null) {
            if (st.targetBossBar != null && st.targetBarShown) {
                event.getPlayer().hideBossBar(st.targetBossBar);
                st.targetBarShown = false;
            }
            clearHolo(st);
        }
    }

    @Override
    public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        if (!"hud".equalsIgnoreCase(command.getName())) return false;
        if (args.length == 0) {
            sender.sendMessage(Component.text(
                    "用法: /hud demo <green|yellow|red> [玩家] | /hud mode <live|demo> [玩家] | /hud menu [profile|maid|compass|close] [玩家] | /hud bless <mine|fish|feather|blade> [玩家] | /hud event <none|meteor|elite> [玩家] | /hud holo [profile|maid] [玩家] | /hud cast [玩家] | /hud style <corner|fallback> [玩家] | /hud pack [玩家]",
                    NamedTextColor.AQUA));
            return true;
        }
        String sub = args[0].toLowerCase(Locale.ROOT);
        boolean isAdminSub = "demo".equals(sub) || "mode".equals(sub) || "event".equals(sub) || "cast".equals(sub);
        if (isAdminSub && sender instanceof Player && !sender.hasPermission("qiandeng.admin")) {
            sender.sendMessage(Component.text("§c缺少管理员权限: qiandeng.admin", NamedTextColor.RED));
            return true;
        }
        if (!isAdminSub && !sender.hasPermission("qiandeng.menu")) {
            sender.sendMessage(Component.text("§c缺少权限: qiandeng.menu", NamedTextColor.RED));
            return true;
        }
        if ("demo".equals(sub) && args.length >= 2) {
            Player target = resolveTarget(sender, args, 2);
            if (target == null) return true;
            HudDemo mode = switch (args[1].toLowerCase(Locale.ROOT)) {
                case "yellow" -> HudDemo.YELLOW;
                case "red" -> HudDemo.RED;
                default -> HudDemo.GREEN;
            };
            PlayerState st = states.computeIfAbsent(target.getUniqueId(), k -> new PlayerState());
            st.liveMode = false;
            st.demo = mode;
            renderPlayerHud(target);
            sender.sendMessage(Component.text("已切换 HUD 演示态 -> " + mode.name() + " (" + target.getName() + ")", NamedTextColor.GREEN));
            return true;
        }
        if ("mode".equals(sub) && args.length >= 2) {
            Player target = resolveTarget(sender, args, 2);
            if (target == null) return true;
            PlayerState st = states.computeIfAbsent(target.getUniqueId(), k -> new PlayerState());
            st.liveMode = "live".equalsIgnoreCase(args[1]);
            renderPlayerHud(target);
            sender.sendMessage(Component.text(
                    "已切换 HUD 数据源 -> " + (st.liveMode ? "LIVE(实时生命/体力)" : "DEMO(演示态)") + " (" + target.getName() + ")",
                    NamedTextColor.AQUA));
            return true;
        }
        if ("bless".equals(sub) && args.length >= 2) {
            Player target = resolveTarget(sender, args, 2);
            if (target == null) return true;
            PlayerState st = states.computeIfAbsent(target.getUniqueId(), k -> new PlayerState());
            st.blessing = switch (args[1].toLowerCase(Locale.ROOT)) {
                case "fish" -> Blessing.FISH;
                case "feather" -> Blessing.FEATHER;
                case "blade" -> Blessing.BLADE;
                default -> Blessing.MINE;
            };
            if (hubStore != null) {
                hubStore.setBlessing(target.getUniqueId(), st.blessing.name(), 30L * 60L * 1000L);
            }
            renderPlayerHud(target);
            sender.sendMessage(Component.text("已切换观星赐福 -> " + st.blessing.title + " (" + st.blessing.bonus + ")", NamedTextColor.GOLD));
            return true;
        }
        if ("event".equals(sub) && args.length >= 2) {
            Player target = resolveTarget(sender, args, 2);
            if (target == null) return true;
            PlayerState st = states.computeIfAbsent(target.getUniqueId(), k -> new PlayerState());
            st.microEvent = switch (args[1].toLowerCase(Locale.ROOT)) {
                case "meteor" -> MicroEvent.METEOR;
                case "elite" -> MicroEvent.ELITE;
                default -> MicroEvent.NONE;
            };
            renderPlayerHud(target);
            sender.sendMessage(Component.text("已切换微事件提示 -> " + st.microEvent.label, NamedTextColor.LIGHT_PURPLE));
            return true;
        }
        if ("style".equals(sub) && args.length >= 2) {
            Player target = resolveTarget(sender, args, 2);
            if (target == null) return true;
            PlayerState st = states.computeIfAbsent(target.getUniqueId(), k -> new PlayerState());
            st.style = "fallback".equalsIgnoreCase(args[1]) ? HudStyle.FALLBACK : HudStyle.CORNER;
            persistSettings(target, st);
            renderPlayerHud(target);
            sender.sendMessage(Component.text("已切换 HUD 渲染模式 -> " + st.style.name(), NamedTextColor.AQUA));
            return true;
        }
        if ("menu".equals(sub)) {
            String tabArg = args.length >= 2 ? args[1].toLowerCase(Locale.ROOT) : "";
            boolean closeOnly = "close".equals(tabArg);
            boolean hasTabArg = closeOnly || "maid".equals(tabArg) || "profile".equals(tabArg)
                    || "compass".equals(tabArg) || "daily".equals(tabArg);
            Player target = resolveTarget(sender, args, hasTabArg ? 2 : 1);
            if (target == null) return true;
            if (closeOnly) {
                target.closeInventory();
            } else {
                MenuTab tab = switch (tabArg) {
                    case "maid" -> MenuTab.MAID;
                    case "compass", "daily" -> MenuTab.COMPASS;
                    default -> MenuTab.PROFILE;
                };
                openGlassMenu(target, tab);
            }
            return true;
        }
        if ("close".equals(sub)) {
            Player target = resolveTarget(sender, args, 1);
            if (target == null) return true;
            target.closeInventory();
            return true;
        }
        if ("holo".equals(sub)) {
            String tabArg = (args.length >= 2) ? args[1].toLowerCase(Locale.ROOT) : "";
            boolean hasTabArg = "maid".equals(tabArg) || "profile".equals(tabArg);
            Player target = resolveTarget(sender, args, hasTabArg ? 2 : 1);
            if (target == null) return true;
            if (hasTabArg) {
                boolean wantMaid = "maid".equals(tabArg);
                PlayerState st = states.computeIfAbsent(target.getUniqueId(), k -> new PlayerState());
                st.holoMaidTab = wantMaid;
                if (!st.holoEntities.isEmpty()) {
                    if (st.holoScreenEntity != null && st.holoScreenEntity.isValid()) {
                        st.holoScreenEntity.text(holoCardText(wantMaid));
                    }
                    target.playSound(target.getLocation(), Sound.BLOCK_AMETHYST_BLOCK_RESONATE,
                            0.7f, wantMaid ? 1.55f : 1.35f);
                    return true;
                }
            }
            toggleHologram(target);
            return true;
        }
        if ("cast".equals(sub)) {
            Player target = resolveTarget(sender, args, 1);
            if (target == null) return true;
            Bukkit.dispatchCommand(Bukkit.getConsoleSender(), "combat cast " + target.getName());
            return true;
        }
        if ("pack".equals(sub)) {
            Player target = resolveTarget(sender, args, 1);
            if (target == null) return true;
            pushResourcePack(target);
            return true;
        }
        return false;
    }

    private Player resolveTarget(CommandSender sender, String[] args, int nameIdx) {
        if (args.length > nameIdx) {
            if (sender instanceof Player p && !p.getName().equalsIgnoreCase(args[nameIdx])
                    && !sender.hasPermission("qiandeng.admin")) {
                sender.sendMessage(Component.text("§c缺少代操作他人权限: qiandeng.admin", NamedTextColor.RED));
                return null;
            }
            Player p = Bukkit.getPlayerExact(args[nameIdx]);
            if (p == null) {
                sender.sendMessage(Component.text("未找到在线玩家: " + args[nameIdx], NamedTextColor.RED));
            }
            return p;
        }
        if (sender instanceof Player p) return p;
        for (Player online : Bukkit.getOnlinePlayers()) {
            return online;
        }
        sender.sendMessage(Component.text("当前无在线玩家。", NamedTextColor.RED));
        return null;
    }

    private void renderPlayerHud(Player player) {
        PlayerState st = states.computeIfAbsent(player.getUniqueId(), k -> new PlayerState());
        if (st.bossBar == null) return;

        WeaponArchetype.StatSnapshot stats = WeaponArchetype.computeStats(this, player);
        WeaponArchetype held = WeaponArchetype.identify(this, player.getInventory().getItemInMainHand());

        int maxHp = st.liveMode ? stats.maxHp() : 205;
        int hp;
        int stam;
        HudDemo tier;
        if (st.liveMode) {
            var maxAttr = player.getAttribute(Attribute.MAX_HEALTH);
            double rawMax = (maxAttr != null && maxAttr.getValue() > 0.0) ? maxAttr.getValue() : 20.0;
            double ratio = Math.max(0.0, Math.min(1.0, player.getHealth() / rawMax));
            hp = Math.max(1, (int) Math.round(ratio * maxHp));
            stam = combatEngine != null ? combatEngine.getStaminaPercent(player) : 100;
            tier = (ratio > 0.50) ? HudDemo.GREEN : (ratio > 0.22 ? HudDemo.YELLOW : HudDemo.RED);
        } else {
            hp = switch (st.demo) {
                case GREEN -> 192;
                case YELLOW -> 82;
                case RED -> 28;
            };
            stam = switch (st.demo) {
                case GREEN -> 90;
                case YELLOW -> 50;
                case RED -> 20;
            };
            tier = st.demo;
        }

        boolean inCombat = combatEngine != null && combatEngine.isInCombat(player);
        long skillCdMs = (held != null && combatEngine != null) ? combatEngine.getSkillCooldownRemainingMs(player, held) : 0L;
        long dodgeCdMs = combatEngine != null ? combatEngine.getDodgeCooldownRemainingMs(player) : 0L;
        int combo = (held != null && combatEngine != null) ? combatEngine.getComboStep(player) : 0;
        boolean parryActive = combatEngine != null && combatEngine.isParryBuffActive(player);
        boolean burstArmed = (held == WeaponArchetype.CROSSBOW) && combatEngine != null && combatEngine.isCrossbowBurstArmed(player);
        boolean skillCooling = skillCdMs > 0L;
        CombatEngine.VfxMode vfxMode = combatEngine != null ? combatEngine.getVfxMode(player) : CombatEngine.VfxMode.SERENE;
        CombatEngine.TargetSnapshot target = combatEngine != null ? combatEngine.getActiveTarget(player) : null;
        int displayLv = st.liveMode ? Math.max(1, player.getLevel()) : 18;

        if (st.style == HudStyle.FALLBACK) {
            st.bossBar.color(hp > maxHp * 0.5 ? BossBar.Color.GREEN : (hp > maxHp * 0.2 ? BossBar.Color.YELLOW : BossBar.Color.RED));
            st.bossBar.progress(Math.max(0.0f, Math.min(1.0f, hp / (float) maxHp)));
            String extraTag = st.microEvent != MicroEvent.NONE ? st.microEvent.label : st.blessing.title;
            st.bossBar.name(Component.text(
                    "栖灯行者 Lv." + displayLv + " | " + player.getName() + " | HP " + hp + "/" + maxHp
                            + " | 体力 " + stam + "% | " + extraTag,
                    NamedTextColor.WHITE));
            if (held != null) {
                String skillBadge = skillCooling ? String.format(Locale.ROOT, " %.1fs", skillCdMs / 1000.0) : " READY";
                String fBadge = dodgeCdMs > 0 ? String.format(Locale.ROOT, " %.1fs", dodgeCdMs / 1000.0) : "";
                player.sendActionBar(Component.text(
                        "[LMB] " + held.lmbShort + (combo > 0 ? " x" + combo : "")
                                + "   [RMB] " + held.rmbShort + skillBadge
                                + "   [F] " + held.fShort + (burstArmed ? " 3X" : fBadge)
                                + "   [SHFT] 举盾",
                        NamedTextColor.GOLD));
            } else {
                player.sendActionBar(Component.text(
                        "[精力] " + st.dailyEnergy + "/360   [委托] " + st.commissionsDone + "/2   [灯币] "
                                + st.coins + "   [赐福] " + st.blessing.title + "   [特效] " + vfxShortTag(vfxMode),
                        NamedTextColor.AQUA));
            }
            renderTargetHud(player, st, target, true);
            return;
        }

        // Exact 231-px composite bossbar pinned to top-left via shader
        st.bossBar.color(BossBar.Color.WHITE);
        st.bossBar.progress(1.0f);

        int hpBucket = Math.max(0, Math.min(20, (int) Math.round((hp / (double) maxHp) * 20.0)));
        int stamBucket = Math.max(0, Math.min(10, (int) Math.round(stam / 10.0)));
        char hpL = (char) ('\uE100' + hpBucket * 2);
        char hpR = (char) ('\uE101' + hpBucket * 2);
        char stamL = (char) ('\uE200' + stamBucket * 2);
        char stamR = (char) ('\uE201' + stamBucket * 2);
        char pillL;
        if (parryActive) {
            pillL = '\uE306';
        } else if (tier == HudDemo.RED) {
            pillL = '\uE304';
        } else if (st.liveMode && stam < 15 && (inCombat || held != null)) {
            pillL = '\uE312';
        } else if ((held != null && skillCooling) || (!st.liveMode && tier == HudDemo.YELLOW)) {
            pillL = '\uE302';
        } else if (st.microEvent != MicroEvent.NONE) {
            pillL = st.microEvent.pillChar;
        } else {
            pillL = st.blessing.pillChar;
        }
        char pillR = (char) (pillL + 1);

        // Row 1: Proportional mixed-case player name on left side of stepped HP bar
        String displayName = player.getName();
        if (displayName.length() > 10) displayName = displayName.substring(0, 10);
        int nameX = 13;
        int row1End = nameX + measureText(displayName);

        // Row 2: Centered HP/MaxHP inside left sub-box (x=142..188) and live LV inside right sub-box (x=190..223)
        String hpReadout = hp + "/" + maxHp;
        String lvReadout = "LV:" + displayLv;
        int hpW = measureText(hpReadout);
        int hpX = 142 + Math.max(1, (46 - hpW) / 2);
        int hpEnd = hpX + hpW;
        int lvW = measureText(lvReadout);
        int lvX = 190 + Math.max(1, (33 - lvW) / 2);
        int row2End = lvX + lvW;
        int padRight = Math.max(0, 231 - row2End);

        Component hudComp = Component.empty()
                .append(tile230('\uE001', '\uE002')).append(space(-231))
                .append(tile230(hpL, hpR)).append(space(-231))
                .append(tile230(stamL, stamR)).append(space(-231))
                .append(tile230(pillL, pillR)).append(space(-231))
                .append(space(nameX))
                .append(Component.text(displayName, C_HUD_WHITE).font(HUD_FONT))
                .append(space(-row1End))
                .append(space(hpX))
                .append(Component.text(encodeRow2(hpReadout), C_HUD_WHITE).font(HUD_FONT))
                .append(space(lvX - hpEnd))
                .append(Component.text(encodeRow2(lvReadout), C_HUD_ACCENT).font(HUD_FONT))
                .append(space(padRight));

        st.bossBar.name(hudComp);
        renderTargetHud(player, st, target, false);

        // Dual-context bottom ActionBar: weapon skills when armed, daily exploration bar when unarmed
        if (held != null) {
            char barL = held.actionBarTileLeft;
            char barR = (char) (barL + 1);

            String b0Txt = combo > 0 ? ("C" + combo) : "--";
            boolean b0Gold = combo == 3;

            String b1Txt;
            boolean b1Gold;
            if (held == WeaponArchetype.CROSSBOW) {
                b1Txt = "BOLT";
                b1Gold = false;
            } else if (skillCooling) {
                b1Txt = String.format(Locale.ROOT, "%.1fs", skillCdMs / 1000.0);
                b1Gold = false;
            } else {
                b1Txt = "RDY";
                b1Gold = true;
            }

            String b2Txt;
            boolean b2Gold;
            if (held == WeaponArchetype.CROSSBOW) {
                if (burstArmed) {
                    b2Txt = "3X";
                    b2Gold = true;
                } else if (skillCooling) {
                    b2Txt = String.format(Locale.ROOT, "%.1fs", skillCdMs / 1000.0);
                    b2Gold = false;
                } else {
                    b2Txt = "RDY";
                    b2Gold = true;
                }
            } else if (dodgeCdMs > 0L) {
                b2Txt = String.format(Locale.ROOT, "%.1fs", dodgeCdMs / 1000.0);
                b2Gold = true;
            } else {
                b2Txt = "RDY";
                b2Gold = false;
            }

            int b0w = measureText(b0Txt);
            int b0x = 53 - b0w / 2;
            int b1w = measureText(b1Txt);
            int b1x = 131 - b1w / 2;
            int b2w = measureText(b2Txt);
            int b2x = 192 - b2w / 2;

            player.sendActionBar(assembleActionBar(barL, barR,
                    new int[]{b0x, b1x, b2x},
                    new String[]{b0Txt, b1Txt, b2Txt},
                    new boolean[]{b0Gold, b1Gold, b2Gold}));
        } else {
            String d0Txt = st.dailyEnergy + "/360";
            String d1Txt = st.commissionsDone + "/2";
            String d2Txt = String.valueOf(st.coins);
            String d3Txt = vfxShortTag(vfxMode);

            int d0x = 53 - measureText(d0Txt) / 2;
            int d1x = 121 - measureText(d1Txt) / 2;
            int d2x = 180 - measureText(d2Txt) / 2;
            int d3x = 233 - measureText(d3Txt) / 2;

            player.sendActionBar(assembleActionBar('\uE408', '\uE409',
                    new int[]{d0x, d1x, d2x, d3x},
                    new String[]{d0Txt, d1Txt, d2Txt, d3Txt},
                    new boolean[]{st.dailyEnergy > 0, st.commissionsDone >= 2, true, false}));
        }
    }

    private static Component assembleActionBar(char barL, char barR, int[] xs, String[] txts, boolean[] golds) {
        int cur = 0;
        Component bar = Component.empty()
                .append(Component.text(String.valueOf(barL), C_BAR_IMG).font(HUD_FONT))
                .append(space(-1))
                .append(Component.text(String.valueOf(barR), C_BAR_IMG).font(HUD_FONT))
                .append(space(-255));
        for (int i = 0; i < xs.length; i++) {
            int gap = xs[i] - cur;
            if (gap != 0) bar = bar.append(space(gap));
            bar = bar.append(Component.text(encodeActionBar(txts[i]), golds[i] ? C_AB_GOLD : C_AB_WHITE).font(HUD_FONT));
            cur = xs[i] + measureText(txts[i]);
        }
        return bar.append(space(Math.max(0, 255 - cur)));
    }

    private static String vfxShortTag(CombatEngine.VfxMode mode) {
        return switch (mode) {
            case SERENE -> "SER";
            case COMPACT -> "CMP";
            case FULL -> "FUL";
            case OFF -> "OFF";
        };
    }

    private void renderTargetHud(Player player, PlayerState st, CombatEngine.TargetSnapshot target, boolean fallback) {
        if (target == null) {
            if (st.targetBossBar != null && st.targetBarShown) {
                player.hideBossBar(st.targetBossBar);
                st.targetBarShown = false;
            }
            return;
        }
        if (st.targetBossBar == null) {
            st.targetBossBar = BossBar.bossBar(Component.empty(), 1.0f, BossBar.Color.WHITE, BossBar.Overlay.PROGRESS);
        }
        if (!st.targetBarShown) {
            player.showBossBar(st.targetBossBar);
            st.targetBarShown = true;
        }
        if (fallback) {
            st.targetBossBar.color(BossBar.Color.RED);
            st.targetBossBar.progress(Math.max(0.0f, Math.min(1.0f, target.hp() / (float) Math.max(1, target.maxHp()))));
            st.targetBossBar.name(Component.text(
                    "目标: " + target.displayName() + " | ARM " + target.armor()
                            + " | HP " + target.hp() + "/" + target.maxHp()
                            + " | DPS " + String.format(Locale.ROOT, "%.1f", target.dps()),
                    NamedTextColor.LIGHT_PURPLE));
            return;
        }

        st.targetBossBar.color(BossBar.Color.WHITE);
        st.targetBossBar.progress(1.0f);

        int bucket = Math.max(0, Math.min(20, (int) Math.round((target.hp() / (double) Math.max(1, target.maxHp())) * 20.0)));
        char fillL = (char) ('\uE802' + bucket * 2);
        char fillR = (char) (fillL + 1);

        String nameTxt = target.asciiName();
        String armTxt = "ARM:" + target.armor();
        String hpTxt = "HP:" + target.hp() + "/" + target.maxHp();
        String dpsTxt = String.format(Locale.ROOT, "DPS:%.1f", target.dps());

        int nameX = 9;
        int nameEnd = nameX + measureText(nameTxt);
        int armW = measureText(armTxt);
        int armX = Math.max(nameEnd + 4, 181 - armW);
        int armEnd = armX + armW;

        int hpX = 9;
        int hpEnd = hpX + measureText(hpTxt);
        int dpsW = measureText(dpsTxt);
        int dpsX = Math.max(hpEnd + 4, 181 - dpsW);
        int dpsEnd = dpsX + dpsW;
        int padRight = Math.max(0, 191 - dpsEnd);

        Component tgtComp = Component.empty()
                .append(tile190('\uE800', '\uE801')).append(space(-191))
                .append(tile190(fillL, fillR)).append(space(-191))
                .append(space(nameX))
                .append(Component.text(encodeTargetTop(nameTxt), C_TGT_WHITE).font(HUD_FONT))
                .append(space(armX - nameEnd))
                .append(Component.text(encodeTargetTop(armTxt), C_TGT_ACCENT).font(HUD_FONT))
                .append(space(-armEnd))
                .append(space(hpX))
                .append(Component.text(encodeRow2(hpTxt), C_TGT_WHITE).font(HUD_FONT))
                .append(space(dpsX - hpEnd))
                .append(Component.text(encodeRow2(dpsTxt), C_TGT_ACCENT).font(HUD_FONT))
                .append(space(padRight));

        st.targetBossBar.name(tgtComp);
    }

    private static Component tile190(char left, char right) {
        return Component.empty()
                .append(Component.text(String.valueOf(left), C_TGT_IMG).font(HUD_FONT))
                .append(space(-1))
                .append(Component.text(String.valueOf(right), C_TGT_IMG).font(HUD_FONT));
    }

    private static String encodeTargetTop(String text) {
        return encodeAtlas(text, '\uE900');
    }

    private static String encodeAtlas(String text, char base) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < text.length(); i++) {
            char ch = text.charAt(i);
            int idx = CH_SET.indexOf(ch);
            sb.append(idx >= 0 ? (char) (base + idx) : ch);
        }
        return sb.toString();
    }

    private static int glyphAdvance(char ch) {
        return switch (ch) {
            case 'i', 'l', 'I', '.', ':' -> 3;
            case 'W', 'M' -> 7;
            case 'w', 'm' -> 6;
            default -> 5;
        };
    }

    private static int measureText(String s) {
        int sum = 0;
        for (int i = 0; i < s.length(); i++) {
            sum += glyphAdvance(s.charAt(i));
        }
        return sum;
    }

    private static Component tile230(char left, char right) {
        return Component.empty()
                .append(Component.text(String.valueOf(left), C_HUD_IMG).font(HUD_FONT))
                .append(space(-1))
                .append(Component.text(String.valueOf(right), C_HUD_IMG).font(HUD_FONT));
    }

    private static String encodeRow2(String text) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < text.length(); i++) {
            char ch = text.charAt(i);
            int idx = CH_SET.indexOf(ch);
            sb.append(idx >= 0 ? (char) ('\uE600' + idx) : ch);
        }
        return sb.toString();
    }

    private static String encodeActionBar(String text) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < text.length(); i++) {
            char ch = text.charAt(i);
            int idx = CH_SET.indexOf(ch);
            sb.append(idx >= 0 ? (char) ('\uE660' + idx) : ch);
        }
        return sb.toString();
    }

    private static Component space(int px) {
        if (px == 0) return Component.empty();
        StringBuilder sb = new StringBuilder();
        boolean neg = px < 0;
        int rem = Math.abs(px);
        int[] bits = {256, 128, 64, 32, 16, 8, 4, 2, 1};
        int[] bitIdx = {8, 7, 6, 5, 4, 3, 2, 1, 0};
        for (int i = 0; i < bits.length; i++) {
            while (rem >= bits[i]) {
                sb.append((char) ((neg ? '\uF800' : '\uF810') + bitIdx[i]));
                rem -= bits[i];
            }
        }
        return Component.text(sb.toString()).font(SPACE_FONT);
    }

    // ==================== SAO Frosted-White 3-Column 54-Slot Character Menu ====================

    private record MenuHolder(UUID owner, MenuTab tab) implements InventoryHolder {
        @Override
        public Inventory getInventory() { return null; }
    }

    private void openGlassMenu(Player player, MenuTab tab) {
        PlayerState st = states.computeIfAbsent(player.getUniqueId(), k -> new PlayerState());
        WeaponArchetype.StatSnapshot stats = WeaponArchetype.computeStats(this, player);
        WeaponArchetype held = WeaponArchetype.identify(this, player.getInventory().getItemInMainHand());
        CombatEngine.VfxMode vfxMode = combatEngine != null ? combatEngine.getVfxMode(player) : CombatEngine.VfxMode.SERENE;
        int mitPct = (int) Math.round(stats.armor() / (stats.armor() + 100.0) * 100.0);

        // Landscape 4x2 tiles (344 x 222 GUI px -> 4 tiles stitched with space(-1) = 345 advance)
        char t0 = switch (tab) {
            case MAID -> '\uE508';
            case COMPASS -> '\uE510';
            default -> '\uE500';
        };
        char t1 = (char) (t0 + 1);
        char t2 = (char) (t0 + 2);
        char t3 = (char) (t0 + 3);
        char b0 = (char) (t0 + 4);
        char b1 = (char) (t0 + 5);
        char b2 = (char) (t0 + 6);
        char b3 = (char) (t0 + 7);
        Component title = Component.empty()
                .append(space(-8))
                .append(Component.text(String.valueOf(t0), C_GUI_IMG).font(HUD_FONT))
                .append(space(-1))
                .append(Component.text(String.valueOf(t1), C_GUI_IMG).font(HUD_FONT))
                .append(space(-1))
                .append(Component.text(String.valueOf(t2), C_GUI_IMG).font(HUD_FONT))
                .append(space(-1))
                .append(Component.text(String.valueOf(t3), C_GUI_IMG).font(HUD_FONT))
                .append(space(-345))
                .append(Component.text(String.valueOf(b0), C_GUI_IMG).font(HUD_FONT))
                .append(space(-1))
                .append(Component.text(String.valueOf(b1), C_GUI_IMG).font(HUD_FONT))
                .append(space(-1))
                .append(Component.text(String.valueOf(b2), C_GUI_IMG).font(HUD_FONT))
                .append(space(-1))
                .append(Component.text(String.valueOf(b3), C_GUI_IMG).font(HUD_FONT));
        Inventory inv = Bukkit.createInventory(new MenuHolder(player.getUniqueId(), tab), 54, title);

        // 4 real clickable slots on row 4 (cols 1,3,5,7 -> slots 37,39,41,43)
        switch (tab) {
            case PROFILE -> {
                String wTitle = held != null ? "§6[主武器] " + held.displayName : "§7未持有四系武器（点击打开巴顿铁匠工坊）";
                String workshopHint = "§e» 点击进入巴顿铁匠工坊（锻造 / 强化 / 维修 / 铭刻）";
                ItemStack mainHand = player.getInventory().getItemInMainHand();
                ItemMeta heldMeta = !mainHand.getType().isAir() ? mainHand.getItemMeta() : null;
                List<String> weaponLore = new ArrayList<>(List.of(
                        "§7攻击力 ATK " + stats.attack() + "  |  法强 SP " + stats.spellPower(),
                        "§e暴击率 " + stats.critChancePct() + "%  ·  生命上限 " + stats.maxHp()));
                if (heldMeta != null) {
                    PersistentDataContainer pdc = heldMeta.getPersistentDataContainer();
                    String itemId = pdc.get(WeaponArchetype.key(this, "item_id"), PersistentDataType.STRING);
                    if (itemId != null) {
                        Integer enh = pdc.get(WeaponArchetype.key(this, "enhance_level"), PersistentDataType.INTEGER);
                        Integer dur = pdc.get(WeaponArchetype.key(this, "soft_durability"), PersistentDataType.INTEGER);
                        String rune = pdc.get(WeaponArchetype.key(this, "rune_id"), PersistentDataType.STRING);
                        weaponLore.add("§b工坊状态: +" + (enh != null ? enh : 0)
                                + "  |  软耐久 " + (dur != null ? dur : 100) + "/100"
                                + (rune != null ? "  |  符文 " + rune : ""));
                    }
                }
                weaponLore.add(workshopHint);
                inv.setItem(37, icon(held != null ? held.material : Material.ANVIL, wTitle, weaponLore));
                inv.setItem(39, icon(Material.DIAMOND_CHESTPLATE, "§b星辉防护 · ARM " + stats.armor(),
                        List.of("§7物理/混合减伤 " + mitPct + "% (ARM/(ARM+100))",
                                "§a特质: 护壁生辉 (完美盾反减伤 15%)",
                                "§e» 点击进入护甲套装锻造台 (12 套)")));
                inv.setItem(41, icon(Material.SPYGLASS, "§b观星祈愿: " + st.blessing.title,
                        List.of("§7效果: " + st.blessing.bonus,
                                "§e» 点击切换当前星运赐福")));
                inv.setItem(43, icon(Material.NETHER_STAR, "§d战斗特效预设: " + vfxMode.name(),
                        List.of("§7SERENE 清辉默认 / COMPACT 团战 / FULL 重磅 / OFF",
                                "§e» 点击轮换特效清晰度")));
            }
            case MAID -> {
                HubStore.CompanionRecord comp = hubStore != null ? hubStore.getCompanion(player.getUniqueId()) : null;
                int bondLv = comp != null ? comp.bondLevel() : 1;
                int bondXp = comp != null ? comp.bondXp() : 0;
                int elo = comp != null ? comp.elo() : 1000;
                inv.setItem(37, icon(Material.PLAYER_HEAD, "§d星咏女仆 · 纱织",
                        List.of("§7羁绊 Lv." + bondLv + " (XP " + bondXp + ")  |  Elo " + elo,
                                "§e» 点击打开苏璃茶馆购茶/喂食提升好感")));
                inv.setItem(39, icon(Material.PAPER, "§b策略配置分享码 (QD-XXXX)",
                        List.of("§7为当前主手武器与女仆策略生成 10 位分享码",
                                "§e» 点击立即生成并输出至聊天栏")));
                inv.setItem(41, icon(Material.COMPARATOR, "§b当前战术: " + st.maidStrategy.cnName,
                        List.of("§7代号: " + st.maidStrategy.code,
                                "§e» 点击轮换女仆擂台策略")));
                CloudMcpServer.PendingProposal pending = cloudMcpServer != null
                        ? cloudMcpServer.getPendingProposal(player.getUniqueId())
                        : null;
                if (pending != null) {
                    inv.setItem(43, icon(Material.NETHER_STAR, "§a★ 待确认 MCP 策略提议: " + pending.strategy(),
                            List.of("§7期望修订 #" + pending.expectedRevision()
                                            + " | 治疗阈值 " + pending.healThreshold()
                                            + "% | 起手 " + pending.openerDelayTicks() + "t",
                                    "§e» 点击确认并应用（或 /hub confirm-proposal）")));
                } else {
                    inv.setItem(43, icon(Material.ENDER_EYE, "§aN.E.K.O. MCP 云端配对",
                            List.of("§7生成 5 分钟一次性配对短码 (/hub pair)",
                                    "§e» 点击获取配对短码（不落日志）")));
                }
            }
            case COMPASS -> {
                int inboxCnt = hubStore != null ? hubStore.countUnclaimedInbox(player.getUniqueId()) : 0;
                inv.setItem(37, icon(Material.AMETHYST_CLUSTER, "§b日常闭环 · 打开 3 选 2 委托板",
                        List.of("§7高产精力: §f" + st.dailyEnergy + " / 360 §7(双倍产出权限)",
                                "§7今日 3 选 2 委托: §a" + st.commissionsDone + " / 2 §7· 灯币 " + st.coins + " · 星徽 " + st.tokens,
                                "§e» 点击直接打开每日 3 选 2 委托板")));
                inv.setItem(39, icon(Material.RECOVERY_COMPASS, "§b主城快捷传送 · 8 大功能区",
                        List.of("§7广场 / 铁匠 / 茶馆 / 公会 / 斗技场 / 观瀑亭 / 圣塔",
                                "§e» 点击打开主城快捷传送目录")));
                inv.setItem(41, icon(Material.CHEST_MINECART, "§e待领邮箱 · Pending Inbox (" + inboxCnt + ")",
                        List.of("§7满包奖励与退件自动安全暂存 30 天",
                                "§7特效预设 (" + vfxMode.name() + ") 请在角色页或 /combat vfx 调整",
                                "§e» 点击打开待领邮箱领取物品")));
                inv.setItem(43, icon(Material.COMPASS, "§6HUD 显示模式: " + st.style.name(),
                        List.of("§7CORNER 星轨界面包  |  FALLBACK 原生/基岩兼容",
                                "§e» 点击切换双端 HUD 渲染样式")));
            }
        }

        // Row 5 quick-control pills (slots 45, 47, 49, 51, 53) intentionally stay empty so
        // ItemRenderer z=+150 depth never occludes the painted overlay pills; onMenuClick still handles clicks.

        player.openInventory(inv);
    }

    @EventHandler
    public void onMenuClick(InventoryClickEvent event) {
        if (!(event.getView().getTopInventory().getHolder() instanceof MenuHolder holder)) return;
        event.setCancelled(true);
        if (!(event.getWhoClicked() instanceof Player player)) return;
        int slot = event.getRawSlot();
        MenuTab currentTab = holder.tab();
        Bukkit.getScheduler().runTask(this, () -> {
            PlayerState st = states.computeIfAbsent(player.getUniqueId(), k -> new PlayerState());
            switch (slot) {
                case 37 -> {
                    if (currentTab == MenuTab.COMPASS) {
                        player.playSound(player.getLocation(), Sound.UI_BUTTON_CLICK, 0.7f, 1.25f);
                        if (hubWorld != null) {
                            hubWorld.openCommissionBoard(player);
                        } else {
                            player.sendMessage(Component.text("✦ 今日高产精力 " + st.dailyEnergy + "/360 · 每日 3 选 2 委托进度 " + st.commissionsDone + "/2", NamedTextColor.AQUA));
                        }
                    } else if (currentTab == MenuTab.PROFILE && gameplayMenus != null) {
                        player.playSound(player.getLocation(), Sound.UI_BUTTON_CLICK, 0.7f, 1.25f);
                        gameplayMenus.openBlacksmithMenu(player);
                    } else if (currentTab == MenuTab.MAID && gameplayMenus != null) {
                        player.playSound(player.getLocation(), Sound.UI_BUTTON_CLICK, 0.7f, 1.25f);
                        gameplayMenus.openTeahouseMenu(player);
                    }
                }
                case 39 -> {
                    if (currentTab == MenuTab.COMPASS && gameplayMenus != null) {
                        player.playSound(player.getLocation(), Sound.UI_BUTTON_CLICK, 0.7f, 1.25f);
                        gameplayMenus.openWarpMenu(player);
                    } else if (currentTab == MenuTab.PROFILE && gameplayMenus != null) {
                        player.playSound(player.getLocation(), Sound.UI_BUTTON_CLICK, 0.7f, 1.25f);
                        gameplayMenus.openForgeArmorMenu(player);
                    } else if (currentTab == MenuTab.MAID && hubStore != null && contentRegistry != null) {
                        String weaponId = "t3_greatsword";
                        String runeId = "rune_frost_edge";
                        ItemStack mainHand = player.getInventory().getItemInMainHand();
                        ItemMeta heldMeta = !mainHand.getType().isAir() ? mainHand.getItemMeta() : null;
                        if (heldMeta != null) {
                            String heldId = heldMeta.getPersistentDataContainer().get(WeaponArchetype.key(this, "item_id"), PersistentDataType.STRING);
                            if (heldId != null && contentRegistry.weapon(heldId) != null) weaponId = heldId;
                            String heldRune = heldMeta.getPersistentDataContainer().get(WeaponArchetype.key(this, "rune_id"), PersistentDataType.STRING);
                            if (heldRune != null && contentRegistry.rune(heldRune) != null) runeId = heldRune;
                        }
                        String code = EquipmentEngine.encodeShareCode(hubStore, player.getUniqueId(), weaponId, runeId, st.maidStrategy.code, 40, 10);
                        player.closeInventory();
                        player.playSound(player.getLocation(), Sound.BLOCK_AMETHYST_BLOCK_CHIME, 0.8f, 1.4f);
                        player.sendMessage(Component.text("✦ 已生成策略配置分享码: " + code + "（可用 /hub share-code inspect " + code + " 查看）", NamedTextColor.GREEN));
                    }
                }
                case 41 -> {
                    if (currentTab == MenuTab.PROFILE) {
                        st.blessing = st.blessing.next();
                        boolean newlyDone = hubWorld != null
                                && hubWorld.applyBlessingFromMenu(player, st.blessing.name());
                        if (hubWorld == null && hubStore != null) {
                            hubStore.setBlessing(player.getUniqueId(), st.blessing.name(), 30L * 60L * 1000L);
                            renderPlayerHud(player);
                        }
                        player.playSound(player.getLocation(), Sound.BLOCK_AMETHYST_BLOCK_CHIME, 0.8f, 1.45f);
                        openGlassMenu(player, MenuTab.PROFILE);
                        player.sendMessage(Component.text("✦ 已切换观星赐福 -> " + st.blessing.title + " (" + st.blessing.bonus + ")", NamedTextColor.GOLD));
                        if (newlyDone) {
                            player.sendMessage(Component.text("✦ 今日委托「观星祈福仪式」已达成，可找米娅或从罗盘领奖！", NamedTextColor.AQUA));
                        }
                    } else if (currentTab == MenuTab.MAID) {
                        st.maidStrategy = st.maidStrategy.next();
                        persistSettings(player, st);
                        player.playSound(player.getLocation(), Sound.UI_BUTTON_CLICK, 0.7f, 1.35f);
                        openGlassMenu(player, MenuTab.MAID);
                        player.sendMessage(Component.text("✦ 已切换女仆战术 -> " + st.maidStrategy.cnName + " (" + st.maidStrategy.code + ")", NamedTextColor.AQUA));
                    } else if (safeDelivery != null) {
                        player.playSound(player.getLocation(), Sound.UI_BUTTON_CLICK, 0.7f, 1.3f);
                        safeDelivery.openInboxGui(player);
                    }
                }
                case 43 -> {
                    if (currentTab == MenuTab.PROFILE && combatEngine != null) {
                        CombatEngine.VfxMode nextMode = combatEngine.cycleVfxMode(player);
                        persistSettings(player, st);
                        player.playSound(player.getLocation(), Sound.UI_BUTTON_CLICK, 0.7f, 1.35f);
                        renderPlayerHud(player);
                        openGlassMenu(player, MenuTab.PROFILE);
                        player.sendMessage(Component.text("✦ 已切换战斗特效预设 -> " + nextMode.name(), NamedTextColor.AQUA));
                    } else if (currentTab == MenuTab.MAID) {
                        player.closeInventory();
                        if (cloudMcpServer != null && cloudMcpServer.getPendingProposal(player.getUniqueId()) != null) {
                            confirmMcpProposal(player);
                        } else if (safeDelivery != null) {
                            safeDelivery.sendPairCodeToPlayer(player);
                        }
                    } else if (currentTab == MenuTab.COMPASS) {
                        st.style = (st.style == HudStyle.CORNER) ? HudStyle.FALLBACK : HudStyle.CORNER;
                        persistSettings(player, st);
                        player.playSound(player.getLocation(), Sound.UI_BUTTON_CLICK, 0.7f, 1.25f);
                        renderPlayerHud(player);
                        openGlassMenu(player, MenuTab.COMPASS);
                        player.sendMessage(Component.text("✦ 已切换 HUD 模式 -> " + st.style.name(), NamedTextColor.GOLD));
                    }
                }
                case 45 -> openGlassMenu(player, MenuTab.PROFILE);
                case 47 -> openGlassMenu(player, MenuTab.MAID);
                case 49 -> openGlassMenu(player, MenuTab.COMPASS);
                case 51 -> {
                    player.closeInventory();
                    toggleHologram(player);
                }
                case 53 -> player.closeInventory();
                default -> {}
            }
        });
    }

    private static ItemStack icon(Material mat, String name, List<String> loreLines) {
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

    // ==================== Vanilla 1.21.1 Arcane-Tech 3D Rotating Terminal ====================

    private void toggleHologram(Player player) {
        PlayerState st = states.computeIfAbsent(player.getUniqueId(), k -> new PlayerState());
        if (!st.holoEntities.isEmpty()) {
            clearHolo(st);
            player.sendMessage(Component.text("已收起星轨魔导 3D 全息终端。", NamedTextColor.GRAY));
            return;
        }
        Location eye = player.getEyeLocation();
        Vector3f forward = eye.getDirection().toVector3f();
        Vector3f horiz = new Vector3f(forward.x, 0f, forward.z);
        if (horiz.lengthSquared() < 1e-4f) horiz.set(0f, 0f, -1f);
        horiz.normalize();

        Location panelCenter = eye.clone().add(horiz.x * 3.65, +0.02, horiz.z * 3.65);
        float facePlayerYaw = (float) Math.toDegrees(Math.atan2(horiz.x, -horiz.z));
        double floorY = player.getLocation().getY() + 0.08;

        Display.Brightness fullBright = new Display.Brightness(15, 15);
        Component magicCircleComp = Component.text("\uE710", NamedTextColor.WHITE).font(HUD_FONT);
        Component backdropHaloComp = Component.text("\uE711", NamedTextColor.WHITE).font(HUD_FONT);
        Component projBeamComp = Component.text("\uE713", NamedTextColor.WHITE).font(HUD_FONT);

        // 1. Floor horizontal rotating Star-Orbit Magic Circle
        Location floorLoc = new Location(player.getWorld(), panelCenter.getX(), floorY, panelCenter.getZ(),
                facePlayerYaw, -90f);
        TextDisplay floorCircle = player.getWorld().spawn(floorLoc, TextDisplay.class, td -> {
            td.setBillboard(Display.Billboard.FIXED);
            td.setBackgroundColor(Color.fromARGB(0, 0, 0, 0));
            td.setShadowed(false);
            td.setLineWidth(512);
            td.setBrightness(fullBright);
            td.setInterpolationDuration(2);
            td.setInterpolationDelay(0);
            td.text(magicCircleComp);
            td.setTransformation(new Transformation(
                    new Vector3f(0f, 0f, 0f),
                    new AxisAngle4f(0f, 0f, 0f, 1f),
                    new Vector3f(0.68f, 0.68f, 0.68f),
                    new AxisAngle4f(0f, 0f, 0f, 1f)));
            td.setPersistent(false);
        });
        st.holoEntities.add(floorCircle);

        // 1b. Upward translucent holographic projection beam cone connecting floor circle to terminal
        Location beamLoc = new Location(player.getWorld(), panelCenter.getX(), floorY + 0.62, panelCenter.getZ(),
                facePlayerYaw, 0f);
        TextDisplay projBeam = player.getWorld().spawn(beamLoc, TextDisplay.class, td -> {
            td.setBillboard(Display.Billboard.FIXED);
            td.setBackgroundColor(Color.fromARGB(0, 0, 0, 0));
            td.setShadowed(false);
            td.setLineWidth(512);
            td.setBrightness(fullBright);
            td.setInterpolationDuration(2);
            td.setInterpolationDelay(0);
            td.text(projBeamComp);
            td.setTransformation(new Transformation(
                    new Vector3f(0f, 0f, 0f),
                    new AxisAngle4f(0f, 0f, 0f, 1f),
                    new Vector3f(0.42f, 0.38f, 0.42f),
                    new AxisAngle4f(0f, 0f, 0f, 1f)));
            td.setPersistent(false);
        });
        st.holoEntities.add(projBeam);

        // 2. Hollow outer orbital astrolabe halo (0.48m behind hologram screen, center clear)
        Location backdropLoc = panelCenter.clone().add(horiz.x * 0.48, 0.0, horiz.z * 0.48);
        backdropLoc.setYaw(facePlayerYaw);
        backdropLoc.setPitch(0f);
        TextDisplay backdropHalo = player.getWorld().spawn(backdropLoc, TextDisplay.class, td -> {
            td.setBillboard(Display.Billboard.FIXED);
            td.setBackgroundColor(Color.fromARGB(0, 0, 0, 0));
            td.setShadowed(false);
            td.setLineWidth(512);
            td.setBrightness(fullBright);
            td.setInterpolationDuration(2);
            td.setInterpolationDelay(0);
            td.text(backdropHaloComp);
            td.setTransformation(new Transformation(
                    new Vector3f(0f, 0f, 0f),
                    new AxisAngle4f(0f, 0f, 0f, 1f),
                    new Vector3f(0.66f, 0.66f, 0.66f),
                    new AxisAngle4f(0f, 0f, 0f, 1f)));
            td.setPersistent(false);
        });
        st.holoEntities.add(backdropHalo);

        // 3. Main translucent 1.53:1 Arcane-Tech floating hologram panel (Profile / AI Maid dual tab)
        Location screenLoc = panelCenter.clone();
        screenLoc.setYaw(facePlayerYaw);
        screenLoc.setPitch(0f);
        Component holoText = holoCardText(st.holoMaidTab);

        TextDisplay holoCard = player.getWorld().spawn(screenLoc, TextDisplay.class, td -> {
            td.setBillboard(Display.Billboard.FIXED);
            td.setBackgroundColor(Color.fromARGB(0, 0, 0, 0));
            td.setShadowed(false);
            td.setLineWidth(512);
            td.setBrightness(fullBright);
            td.text(holoText);
            td.setTransformation(new Transformation(
                    new Vector3f(0f, -0.02f, 0f),
                    new AxisAngle4f(0f, 0f, 1f, 0f),
                    new Vector3f(0.36f, 0.36f, 0.36f),
                    new AxisAngle4f(0f, 0f, 1f, 0f)));
            td.setPersistent(false);
        });
        st.holoScreenEntity = holoCard;
        st.holoEntities.add(holoCard);

        // 4. Floating spinning energy focal crystal above floor astrolabe center
        Location coreLoc = new Location(player.getWorld(), panelCenter.getX(),
                floorY + 0.30, panelCenter.getZ(), facePlayerYaw, 0f);
        ItemDisplay energyCore = player.getWorld().spawn(coreLoc, ItemDisplay.class, id -> {
            id.setItemStack(new ItemStack(Material.NETHER_STAR));
            id.setBillboard(Display.Billboard.FIXED);
            id.setBrightness(fullBright);
            id.setInterpolationDuration(2);
            id.setInterpolationDelay(0);
            id.setTransformation(new Transformation(
                    new Vector3f(0f, 0f, 0f),
                    new AxisAngle4f(0f, 0f, 1f, 0f),
                    new Vector3f(0.24f, 0.24f, 0.24f),
                    new AxisAngle4f(0f, 0f, 1f, 0f)));
            id.setPersistent(false);
        });
        st.holoEntities.add(energyCore);

        // 5. Invisible clickable Interaction hotzones aligned over center orbital rail
        Vector3f right = new Vector3f(-horiz.z, 0f, horiz.x);
        spawnHoloButton(player, st, panelCenter, right, +0.02, +0.26, "profile");
        spawnHoloButton(player, st, panelCenter, right, +0.02, +0.06, "maid");
        spawnHoloButton(player, st, panelCenter, right, +0.02, -0.14, "bless");
        spawnHoloButton(player, st, panelCenter, right, +0.02, -0.44, "close");

        // Smooth 2-tick rotation & fine triple-strand rising spiral starlight dust
        Particle.DustOptions cyanDust = new Particle.DustOptions(Color.fromRGB(0x38BDF8), 0.38f);
        Particle.DustOptions goldDust = new Particle.DustOptions(Color.fromRGB(0xF5B31A), 0.38f);
        Particle.DustOptions violetDust = new Particle.DustOptions(Color.fromRGB(0xA855F7), 0.38f);
        final int[] tickStep = {0};
        st.holoTask = Bukkit.getScheduler().runTaskTimer(this, () -> {
            if (!floorCircle.isValid() || !backdropHalo.isValid() || !projBeam.isValid() || !energyCore.isValid()) {
                clearHolo(st);
                return;
            }
            tickStep[0]++;
            float floorAngle = (float) Math.toRadians((tickStep[0] * 3.0) % 360.0);
            float haloAngle = (float) Math.toRadians((-tickStep[0] * 2.0) % 360.0);
            float coreYaw = (float) Math.toRadians((tickStep[0] * 8.0) % 360.0);

            floorCircle.setInterpolationDelay(0);
            floorCircle.setInterpolationDuration(2);
            floorCircle.setTransformation(new Transformation(
                    new Vector3f(0f, 0f, 0f),
                    new AxisAngle4f(floorAngle, 0f, 0f, 1f),
                    new Vector3f(0.68f, 0.68f, 0.68f),
                    new AxisAngle4f(0f, 0f, 0f, 1f)));

            backdropHalo.setInterpolationDelay(0);
            backdropHalo.setInterpolationDuration(2);
            backdropHalo.setTransformation(new Transformation(
                    new Vector3f(0f, 0f, 0f),
                    new AxisAngle4f(haloAngle, 0f, 0f, 1f),
                    new Vector3f(0.66f, 0.66f, 0.66f),
                    new AxisAngle4f(0f, 0f, 0f, 1f)));

            projBeam.setInterpolationDelay(0);
            projBeam.setInterpolationDuration(2);
            float beamPulseY = 0.38f + (float) Math.sin(tickStep[0] * 0.14) * 0.02f;
            projBeam.setTransformation(new Transformation(
                    new Vector3f(0f, 0f, 0f),
                    new AxisAngle4f(0f, 0f, 0f, 1f),
                    new Vector3f(0.42f, beamPulseY, 0.42f),
                    new AxisAngle4f(0f, 0f, 0f, 1f)));

            energyCore.setInterpolationDelay(0);
            energyCore.setInterpolationDuration(2);
            float bobY = (float) Math.sin(tickStep[0] * 0.16) * 0.035f;
            energyCore.setTransformation(new Transformation(
                    new Vector3f(0f, bobY, 0f),
                    new AxisAngle4f(coreYaw, 0f, 1f, 0f),
                    new Vector3f(0.24f, 0.24f, 0.24f),
                    new AxisAngle4f(0f, 0f, 1f, 0f)));

            // Ultra-fine triple-strand helical dust rising from magic circle into projection beam
            double phase = (tickStep[0] % 24) / 24.0;
            for (int k = 0; k < 3; k++) {
                double pAng = Math.toRadians(tickStep[0] * 14.0 + k * 120.0);
                double px = panelCenter.getX() + 0.92 * Math.cos(pAng);
                double pz = panelCenter.getZ() + 0.92 * Math.sin(pAng);
                double py = floorY + 0.04 + phase * 0.58;
                Particle.DustOptions strand = switch (k) {
                    case 0 -> cyanDust;
                    case 1 -> goldDust;
                    default -> violetDust;
                };
                player.getWorld().spawnParticle(Particle.DUST, px, py, pz, 1, 0.01, 0.01, 0.01, strand);
            }
        }, 2L, 2L);

        player.sendMessage(Component.text("已在前方展开星轨魔导 3D 旋转全息终端（可右键中轴按钮切换/交互）！", NamedTextColor.AQUA));
    }

    private static Component holoCardText(boolean maidTab) {
        char base = maidTab ? '\uE704' : '\uE700';
        return Component.empty()
                .append(Component.text(String.valueOf(base), NamedTextColor.WHITE).font(HUD_FONT))
                .append(space(-1))
                .append(Component.text(String.valueOf((char) (base + 1)), NamedTextColor.WHITE).font(HUD_FONT))
                .append(space(-231))
                .append(Component.text(String.valueOf((char) (base + 2)), NamedTextColor.WHITE).font(HUD_FONT))
                .append(space(-1))
                .append(Component.text(String.valueOf((char) (base + 3)), NamedTextColor.WHITE).font(HUD_FONT));
    }

    private static void spawnHoloButton(Player player, PlayerState st, Location center,
            Vector3f right, double dxRight, double dyUp, String actionId) {
        Location loc = center.clone().add(right.x * dxRight, dyUp - 0.14, right.z * dxRight);
        Interaction btn = player.getWorld().spawn(loc, Interaction.class, in -> {
            in.setInteractionWidth(0.38f);
            in.setInteractionHeight(0.28f);
            in.setResponsive(true);
            in.setPersistent(false);
        });
        st.holoEntities.add(btn);
        st.holoButtons.put(btn.getUniqueId(), actionId);
    }

    @EventHandler
    public void onHoloButtonClick(PlayerInteractEntityEvent event) {
        if (event.getHand() != EquipmentSlot.HAND) return;
        Player player = event.getPlayer();
        PlayerState st = states.get(player.getUniqueId());
        if (st == null) return;
        String action = st.holoButtons.get(event.getRightClicked().getUniqueId());
        if (action == null) return;
        event.setCancelled(true);
        switch (action) {
            case "profile" -> {
                st.holoMaidTab = false;
                if (st.holoScreenEntity != null && st.holoScreenEntity.isValid()) {
                    st.holoScreenEntity.text(holoCardText(false));
                }
                player.playSound(player.getLocation(), Sound.BLOCK_AMETHYST_BLOCK_RESONATE, 0.7f, 1.35f);
            }
            case "maid" -> {
                st.holoMaidTab = true;
                if (st.holoScreenEntity != null && st.holoScreenEntity.isValid()) {
                    st.holoScreenEntity.text(holoCardText(true));
                }
                player.playSound(player.getLocation(), Sound.BLOCK_AMETHYST_BLOCK_RESONATE, 0.7f, 1.55f);
            }
            case "bless" -> {
                st.blessing = st.blessing.next();
                if (hubWorld != null) {
                    hubWorld.applyBlessingFromMenu(player, st.blessing.name());
                } else {
                    if (hubStore != null) {
                        hubStore.setBlessing(player.getUniqueId(), st.blessing.name(), 30L * 60L * 1000L);
                    }
                    renderPlayerHud(player);
                }
                player.playSound(player.getLocation(), Sound.BLOCK_BEACON_POWER_SELECT, 0.7f, 1.45f);
                if (st.holoScreenEntity != null && st.holoScreenEntity.isValid()) {
                    Location center = st.holoScreenEntity.getLocation();
                    Particle.DustOptions blessGold = new Particle.DustOptions(Color.fromRGB(0xFCD34D), 0.9f);
                    for (int i = 0; i < 16; i++) {
                        double a = Math.toRadians(i * 22.5);
                        player.getWorld().spawnParticle(Particle.DUST,
                                center.getX() + 0.6 * Math.cos(a),
                                center.getY() + 0.1 * Math.sin(a * 2),
                                center.getZ() + 0.6 * Math.sin(a),
                                1, 0.02, 0.02, 0.02, blessGold);
                    }
                }
                player.sendMessage(Component.text("✦ 观星祈愿 · 已切换 " + st.blessing.title + " (" + st.blessing.bonus + ")！", NamedTextColor.GOLD));
            }
            case "close" -> {
                clearHolo(st);
                player.playSound(player.getLocation(), Sound.BLOCK_BEACON_DEACTIVATE, 0.65f, 1.25f);
                player.sendMessage(Component.text("已收起星轨魔导 3D 全息终端。", NamedTextColor.GRAY));
            }
            default -> {}
        }
    }

    private static void clearHolo(PlayerState st) {
        if (st.holoTask != null) {
            st.holoTask.cancel();
            st.holoTask = null;
        }
        st.holoButtons.clear();
        st.holoScreenEntity = null;
        for (Entity e : st.holoEntities) {
            if (e != null && e.isValid()) e.remove();
        }
        st.holoEntities.clear();
    }
}
