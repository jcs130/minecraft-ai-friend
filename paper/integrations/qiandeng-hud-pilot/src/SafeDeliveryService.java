package org.qiandengji.hudpilot;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Consumer;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.Bukkit;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.Sound;
import org.bukkit.command.Command;
import org.bukkit.command.CommandExecutor;
import org.bukkit.command.CommandSender;
import org.bukkit.command.TabCompleter;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryHolder;
import org.bukkit.inventory.ItemFlag;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.PlayerInventory;
import org.bukkit.inventory.meta.ItemMeta;
import org.bukkit.persistence.PersistentDataContainer;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.plugin.Plugin;

/**
 * Provides Pending Inbox overflow protection, atomic SHA-256 quoteId inventory
 * recycling (/recycle), and cloud MCP one-time pair-code / Bearer token auth.
 */
public final class SafeDeliveryService implements Listener, CommandExecutor, TabCompleter {
    private static final long INBOX_TTL_MS = 30L * 24L * 3600L * 1000L;
    private static final long QUOTE_TTL_MS = 60L * 1000L;
    private static final String PAIR_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

    private record InboxHolder(UUID owner, Map<Integer, String> slotInboxIds) implements InventoryHolder {
        @Override
        public Inventory getInventory() { return null; }
    }

    private record QuotedSlot(int slot, String sha256Hex, int coins) {}

    private record RecycleQuote(
            String quoteId,
            UUID owner,
            List<QuotedSlot> items,
            int totalCoins,
            long expiresAtMs
    ) {}

    private record PairCodeEntry(UUID owner, long expiresAtMs) {}

    public record PairTokenResult(UUID owner, String bearerToken, long expiresAtMs) {}

    public record RecycleQuoteSummary(String quoteId, int slotCount, int totalCoins) {}

    /**
     * Pure Java pairing & Bearer token helper so offline tests can exercise
     * pairing, single-use code exchange, SHA-256 storage, and revocation without Bukkit.
     */
    static final class PairingAuthManager {
        private final HubStore store;
        private final long pairCodeTtlMs;
        private final long tokenTtlMs;
        private final SecureRandom rng = new SecureRandom();
        private final Map<String, PairCodeEntry> activePairCodes = new ConcurrentHashMap<>();

        PairingAuthManager(HubStore store, long pairCodeTtlMs, long tokenTtlMs) {
            this.store = store;
            this.pairCodeTtlMs = Math.max(1_000L, pairCodeTtlMs);
            this.tokenTtlMs = Math.max(60_000L, tokenTtlMs);
        }

        String issuePairCode(UUID playerUuid) {
            pruneExpired();
            String code = "QD-" + randomCode(6);
            activePairCodes.put(code, new PairCodeEntry(playerUuid, System.currentTimeMillis() + pairCodeTtlMs));
            return code;
        }

        PairTokenResult exchangePairCode(String rawCode) {
            pruneExpired();
            if (rawCode == null || rawCode.isBlank()) return null;
            String normalized = rawCode.trim().toUpperCase(Locale.ROOT);
            PairCodeEntry entry = activePairCodes.remove(normalized);
            long now = System.currentTimeMillis();
            if (entry == null || entry.expiresAtMs() < now) {
                return null;
            }
            byte[] tokenBytes = new byte[32];
            rng.nextBytes(tokenBytes);
            String rawBearer = Base64.getUrlEncoder().withoutPadding().encodeToString(tokenBytes);
            String tokenHash = sha256Hex(rawBearer.getBytes(StandardCharsets.UTF_8));
            long exp = now + tokenTtlMs;
            store.issueMcpTokenHash(entry.owner(), tokenHash, exp);
            return new PairTokenResult(entry.owner(), rawBearer, exp);
        }

        UUID verifyBearerToken(String rawBearer) {
            if (rawBearer == null || rawBearer.isBlank()) return null;
            String tokenHash = sha256Hex(rawBearer.trim().getBytes(StandardCharsets.UTF_8));
            return store.resolveMcpTokenOwner(tokenHash);
        }

        int revokePlayerTokens(UUID playerUuid) {
            return store.revokeAllMcpTokens(playerUuid);
        }

        private void pruneExpired() {
            long now = System.currentTimeMillis();
            activePairCodes.entrySet().removeIf(e -> e.getValue().expiresAtMs() < now);
        }

        private String randomCode(int len) {
            StringBuilder sb = new StringBuilder(len);
            for (int i = 0; i < len; i++) {
                sb.append(PAIR_ALPHABET.charAt(rng.nextInt(PAIR_ALPHABET.length())));
            }
            return sb.toString();
        }
    }

    private final Plugin plugin;
    private final HubStore store;
    private final HubConfig config;
    private final Consumer<Player> refreshPlayerCallback;
    private final PairingAuthManager pairingAuth;
    private final NamespacedKey keyLocked;
    private final Map<UUID, RecycleQuote> quotesByPlayer = new ConcurrentHashMap<>();
    private final SecureRandom quoteRng = new SecureRandom();

    public SafeDeliveryService(Plugin plugin, HubStore store, HubConfig config,
                               Consumer<Player> refreshPlayerCallback) {
        this.plugin = plugin;
        this.store = store;
        this.config = config;
        this.refreshPlayerCallback = refreshPlayerCallback;
        this.pairingAuth = new PairingAuthManager(
                store,
                config.mcpPairCodeTtlSeconds() * 1000L,
                config.mcpTokenTtlDays() * 24L * 3600L * 1000L
        );
        this.keyLocked = new NamespacedKey(plugin, "locked");
    }

    // ==================== Pending Inbox Overflow Delivery ====================

    public int giveOrInbox(Player player, ItemStack item, String sourceType, String title) {
        if (player == null || item == null || item.getType().isAir()) return 0;
        Map<Integer, ItemStack> leftover = player.getInventory().addItem(item.clone());
        if (leftover.isEmpty()) return 0;

        int stored = 0;
        for (ItemStack rem : leftover.values()) {
            if (rem == null || rem.getType().isAir()) continue;
            String blob = Base64.getEncoder().encodeToString(rem.serializeAsBytes());
            String label = title + (rem.getAmount() > 1 ? " x" + rem.getAmount() : "");
            store.enqueueInbox(player.getUniqueId(), sourceType, label, blob, INBOX_TTL_MS);
            stored++;
        }
        if (stored > 0) {
            player.sendMessage(Component.text(
                    "✦ 背包已满，已安全转入 /inbox 待领邮箱（" + stored + " 组，保留 30 天）。",
                    NamedTextColor.YELLOW));
        }
        return stored;
    }

    public void openInboxGui(Player player) {
        List<HubStore.InboxEntry> entries = store.listUnclaimedInbox(player.getUniqueId(), 18);
        Map<Integer, String> slotMap = new HashMap<>();
        Inventory inv = Bukkit.createInventory(
                new InboxHolder(player.getUniqueId(), slotMap),
                27,
                Component.text("待领邮箱 · Pending Inbox", NamedTextColor.DARK_AQUA)
        );
        ItemStack pane = guiItem(Material.GRAY_STAINED_GLASS_PANE, " ", List.of());
        for (int i = 0; i < 27; i++) inv.setItem(i, pane);

        for (int i = 0; i < Math.min(18, entries.size()); i++) {
            HubStore.InboxEntry e = entries.get(i);
            ItemStack preview = deserializeItemSafe(e.itemBlob());
            if (preview == null) {
                preview = new ItemStack(Material.PAPER);
            }
            ItemMeta meta = preview.getItemMeta();
            if (meta != null) {
                List<Component> lore = meta.lore() != null ? new ArrayList<>(meta.lore()) : new ArrayList<>();
                lore.add(Component.text("§8来源: " + e.sourceType() + " · 编号 " + e.inboxId())
                        .decoration(TextDecoration.ITALIC, false));
                lore.add(Component.text("§e» 点击领取到背包").decoration(TextDecoration.ITALIC, false));
                meta.lore(lore);
                preview.setItemMeta(meta);
            }
            inv.setItem(i, preview);
            slotMap.put(i, e.inboxId());
        }

        inv.setItem(22, guiItem(Material.CHEST_MINECART, "§b待领物品统计", List.of(
                "§7当前待领数量: §e" + entries.size(),
                "§7队列有效期: §f30 天（满包奖励自动安全暂存）"
        )));
        inv.setItem(26, guiItem(Material.BARRIER, "§c关闭", List.of("§7返回")));
        player.openInventory(inv);
    }

    @EventHandler
    public void onInboxClick(InventoryClickEvent event) {
        InventoryHolder holder = event.getView().getTopInventory().getHolder();
        if (!(holder instanceof InboxHolder ih)) return;
        event.setCancelled(true);
        if (!(event.getWhoClicked() instanceof Player player)) return;
        if (!ih.owner().equals(player.getUniqueId())) return;

        int slot = event.getRawSlot();
        if (slot == 26) {
            Bukkit.getScheduler().runTask(plugin, () -> player.closeInventory());
            return;
        }
        String inboxId = ih.slotInboxIds().get(slot);
        if (inboxId == null) return;

        Bukkit.getScheduler().runTask(plugin, () -> {
            if (player.getInventory().firstEmpty() < 0) {
                player.playSound(player.getLocation(), Sound.BLOCK_NOTE_BLOCK_BASS, 0.6f, 0.8f);
                player.sendMessage(Component.text("§c背包已无空位，请整理后再点击领取！", NamedTextColor.RED));
                return;
            }
            HubStore.InboxEntry claimed = store.claimInboxItemAtomic(player.getUniqueId(), inboxId);
            if (claimed == null) {
                player.sendMessage(Component.text("§7该物品已被领取或已过期。", NamedTextColor.GRAY));
                openInboxGui(player);
                return;
            }
            ItemStack restored = deserializeItemSafe(claimed.itemBlob());
            if (restored == null || !player.getInventory().addItem(restored).isEmpty()) {
                store.unclaimInboxItem(inboxId);
                player.sendMessage(Component.text("§c领取失败，物品已安全回退至待领邮箱。", NamedTextColor.RED));
                openInboxGui(player);
                return;
            }
            player.playSound(player.getLocation(), Sound.ENTITY_ITEM_PICKUP, 0.7f, 1.35f);
            player.sendMessage(Component.text("✦ 已从待领邮箱取出：" + claimed.title(), NamedTextColor.GREEN));
            openInboxGui(player);
        });
    }

    private static ItemStack deserializeItemSafe(String blob) {
        try {
            byte[] bytes = Base64.getDecoder().decode(blob);
            return ItemStack.deserializeBytes(bytes);
        } catch (Exception ex) {
            return null;
        }
    }

    // ==================== Atomic quoteId Inventory Recycle ====================

    public boolean isProtectedFromRecycle(ItemStack item) {
        if (item == null || item.getType().isAir()) return true;
        if (WeaponArchetype.identify(plugin, item) != null) return true;
        if (WeaponArchetype.isCustomItem(plugin, item, "shield")) return true;
        if (WeaponArchetype.isCustomItem(plugin, item, "dodge_feather")) return true;
        ItemMeta meta = item.getItemMeta();
        if (meta != null) {
            if (meta.isUnbreakable()) return true;
            PersistentDataContainer pdc = meta.getPersistentDataContainer();
            if (pdc.has(WeaponArchetype.key(plugin, "special_item"), PersistentDataType.STRING)) {
                return true;
            }
            Byte lockedByte = pdc.get(keyLocked, PersistentDataType.BYTE);
            Integer lockedInt = pdc.get(keyLocked, PersistentDataType.INTEGER);
            if ((lockedByte != null && lockedByte != 0) || (lockedInt != null && lockedInt != 0)) {
                return true;
            }
        }
        return false;
    }

    private static int estimateRecycleUnitValue(Material mat) {
        return switch (mat) {
            case DIAMOND, EMERALD, AMETHYST_CLUSTER -> 14;
            case GOLD_INGOT, RAW_GOLD, GOLD_ORE, DEEPSLATE_GOLD_ORE -> 8;
            case IRON_INGOT, RAW_IRON, IRON_ORE, DEEPSLATE_IRON_ORE -> 5;
            case COPPER_INGOT, RAW_COPPER, AMETHYST_SHARD, COD, SALMON, TROPICAL_FISH, PUFFERFISH -> 3;
            default -> 2;
        };
    }

    private static String computeSlotHash(int slot, ItemStack item) {
        byte[] itemBytes = item.serializeAsBytes();
        String payload = slot + "|" + item.getType().name() + "|" + item.getAmount() + "|"
                + Base64.getEncoder().encodeToString(itemBytes);
        return sha256Hex(payload.getBytes(StandardCharsets.UTF_8));
    }

    public void createRecycleQuote(Player player) {
        store.loadOrCreate(player.getUniqueId(), player.getName());
        PlayerInventory inv = player.getInventory();
        List<QuotedSlot> quoted = new ArrayList<>();
        int totalCoins = 0;

        // Scan only main inventory slots 9..35; never touch hotbar 0..8, armor, or offhand
        for (int slot = 9; slot < 36; slot++) {
            ItemStack item = inv.getItem(slot);
            if (isProtectedFromRecycle(item)) continue;
            int stackCoins = Math.max(1, estimateRecycleUnitValue(item.getType()) * item.getAmount());
            quoted.add(new QuotedSlot(slot, computeSlotHash(slot, item), stackCoins));
            totalCoins += stackCoins;
        }

        if (quoted.isEmpty()) {
            quotesByPlayer.remove(player.getUniqueId());
            player.sendMessage(Component.text(
                    "§7主背包 (第 10–36 格) 暂无可回收物品；快捷栏、罗盘与 Unbreakable/锁定装备已自动保护。",
                    NamedTextColor.GRAY));
            return;
        }

        String quoteId = "RQ-" + String.format(Locale.ROOT, "%06X", quoteRng.nextInt(0x1000000));
        long expiresAt = System.currentTimeMillis() + QUOTE_TTL_MS;
        quotesByPlayer.put(player.getUniqueId(), new RecycleQuote(quoteId, player.getUniqueId(), quoted, totalCoins, expiresAt));

        player.playSound(player.getLocation(), Sound.BLOCK_AMETHYST_BLOCK_CHIME, 0.7f, 1.3f);
        player.sendMessage(Component.text(String.format(Locale.ROOT,
                "✦ 原子回收报价 [%s]：%d 格物资共估价 %d 灯币（60 秒有效）。输入 /recycle confirm %s 确认结算。",
                quoteId, quoted.size(), totalCoins, quoteId), NamedTextColor.GOLD));
    }

    public RecycleQuoteSummary getActiveRecycleQuote(UUID uuid) {
        RecycleQuote q = quotesByPlayer.get(uuid);
        if (q == null) return null;
        if (System.currentTimeMillis() > q.expiresAtMs()) {
            quotesByPlayer.remove(uuid, q);
            return null;
        }
        return new RecycleQuoteSummary(q.quoteId(), q.items().size(), q.totalCoins());
    }

    public void confirmRecycleQuote(Player player, String rawQuoteId) {
        if (rawQuoteId == null || rawQuoteId.isBlank()) {
            player.sendMessage(Component.text("用法: /recycle confirm <quoteId>", NamedTextColor.YELLOW));
            return;
        }
        String normId = rawQuoteId.trim().toUpperCase(Locale.ROOT);
        RecycleQuote quote = quotesByPlayer.get(player.getUniqueId());
        if (quote == null || !quote.quoteId().equals(normId)) {
            player.sendMessage(Component.text("§c未找到有效报价单，请先执行 /recycle 生成新报价。", NamedTextColor.RED));
            return;
        }
        if (System.currentTimeMillis() > quote.expiresAtMs()) {
            quotesByPlayer.remove(player.getUniqueId());
            player.sendMessage(Component.text("§c报价单已超过 60 秒过期，请重新执行 /recycle。", NamedTextColor.RED));
            return;
        }

        PlayerInventory inv = player.getInventory();
        for (QuotedSlot qs : quote.items()) {
            ItemStack live = inv.getItem(qs.slot());
            if (isProtectedFromRecycle(live) || !computeSlotHash(qs.slot(), live).equals(qs.sha256Hex())) {
                quotesByPlayer.remove(player.getUniqueId());
                player.playSound(player.getLocation(), Sound.BLOCK_NOTE_BLOCK_BASS, 0.7f, 0.7f);
                player.sendMessage(Component.text(
                        "§c背包内容在报价后发生变动（SHA-256 校验未通过），本次回收已原子回滚！",
                        NamedTextColor.RED));
                return;
            }
        }

        // Consume quote before mutating inventory/ledger
        if (!quotesByPlayer.remove(player.getUniqueId(), quote)) {
            return;
        }
        HubStore.CurrencyTxStatus tx = store.applyCurrencyDeltaAtomic(
                player.getUniqueId(), quote.totalCoins(), 0,
                "atomic_recycle:" + quote.quoteId(),
                "recycle:" + quote.quoteId()
        );
        if (tx != HubStore.CurrencyTxStatus.SUCCESS) {
            player.sendMessage(Component.text("§c回收结算状态异常 (" + tx + ")，背包物品未扣除。", NamedTextColor.RED));
            return;
        }
        for (QuotedSlot qs : quote.items()) {
            inv.setItem(qs.slot(), null);
        }
        if (refreshPlayerCallback != null) {
            refreshPlayerCallback.accept(player);
        }
        player.playSound(player.getLocation(), Sound.ENTITY_EXPERIENCE_ORB_PICKUP, 0.8f, 1.3f);
        player.sendMessage(Component.text(String.format(Locale.ROOT,
                "✦ 原子回收完成 [%s]：已安全结算 %d 格物资，入账 +%d 灯币！",
                quote.quoteId(), quote.items().size(), quote.totalCoins()), NamedTextColor.GREEN));
    }

    // ==================== Cloud MCP Pairing & Token Auth ====================

    public void sendPairCodeToPlayer(Player player) {
        String code = pairingAuth.issuePairCode(player.getUniqueId());
        int ttlSec = config.mcpPairCodeTtlSeconds();
        player.playSound(player.getLocation(), Sound.BLOCK_NOTE_BLOCK_CHIME, 0.75f, 1.45f);
        // Never log the plaintext pair code to server console or disk
        player.sendMessage(Component.text(
                "✦ 一次性 MCP 配对短码（" + ttlSec + " 秒有效，切勿泄露）：" + code,
                NamedTextColor.AQUA));
        player.sendMessage(Component.text(
                "§7如需吊销所有外部令牌，请执行 /hub revoke。",
                NamedTextColor.GRAY));
    }

    public PairTokenResult exchangePairCode(String code) {
        return pairingAuth.exchangePairCode(code);
    }

    public UUID verifyBearerToken(String rawBearer) {
        return pairingAuth.verifyBearerToken(rawBearer);
    }

    public int revokePlayerTokens(Player player) {
        return pairingAuth.revokePlayerTokens(player.getUniqueId());
    }

    PairingAuthManager getPairingAuth() {
        return pairingAuth;
    }

    // ==================== /inbox & /recycle Commands ====================

    @Override
    public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        if ("inbox".equalsIgnoreCase(command.getName())) {
            if (!sender.hasPermission("qiandeng.inbox")) {
                sender.sendMessage(Component.text("§c缺少权限: qiandeng.inbox", NamedTextColor.RED));
                return true;
            }
            if (args.length > 0 && "test-overflow".equalsIgnoreCase(args[0])) {
                if (!sender.hasPermission("qiandeng.admin")) {
                    sender.sendMessage(Component.text("§c缺少管理员权限: qiandeng.admin", NamedTextColor.RED));
                    return true;
                }
                Player target = args.length > 1 ? Bukkit.getPlayerExact(args[1]) : (sender instanceof Player p ? p : null);
                if (target == null) {
                    sender.sendMessage(Component.text("请指定在线玩家。", NamedTextColor.RED));
                    return true;
                }
                ItemStack sample = guiItem(Material.EMERALD, "§a[补给] 星辉试炼凭证",
                        List.of("§7Pending Inbox 测试补发物品"));
                String blob = Base64.getEncoder().encodeToString(sample.serializeAsBytes());
                String id = store.enqueueInbox(target.getUniqueId(), "ADMIN_TEST", "星辉试炼凭证", blob, INBOX_TTL_MS);
                sender.sendMessage(Component.text("✦ 已写入 Pending Inbox (" + id + ") 给 " + target.getName(), NamedTextColor.GREEN));
                return true;
            }
            if (!(sender instanceof Player player)) {
                sender.sendMessage(Component.text("控制台请使用 /inbox test-overflow <玩家>。", NamedTextColor.YELLOW));
                return true;
            }
            openInboxGui(player);
            return true;
        }

        if ("recycle".equalsIgnoreCase(command.getName())) {
            if (!sender.hasPermission("qiandeng.recycle")) {
                sender.sendMessage(Component.text("§c缺少权限: qiandeng.recycle", NamedTextColor.RED));
                return true;
            }
            if (!(sender instanceof Player player)) {
                sender.sendMessage(Component.text("该指令仅限玩家本人执行。", NamedTextColor.RED));
                return true;
            }
            if (args.length >= 2 && "confirm".equalsIgnoreCase(args[0])) {
                confirmRecycleQuote(player, args[1]);
            } else {
                createRecycleQuote(player);
            }
            return true;
        }
        return false;
    }

    @Override
    public List<String> onTabComplete(CommandSender sender, Command command, String alias, String[] args) {
        if ("inbox".equalsIgnoreCase(command.getName()) && args.length == 1 && sender.hasPermission("qiandeng.admin")) {
            return List.of("test-overflow");
        }
        if ("recycle".equalsIgnoreCase(command.getName()) && args.length == 1) {
            return List.of("quote", "confirm");
        }
        return List.of();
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

    public static String sha256Hex(byte[] data) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(data);
            StringBuilder sb = new StringBuilder(digest.length * 2);
            for (byte b : digest) {
                sb.append(String.format("%02x", b & 0xFF));
            }
            return sb.toString();
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException("SHA-256 unavailable", ex);
        }
    }

    // Standalone offline test verifying pair code single-use exchange, SHA-256 verification, and revocation
    public static void main(String[] args) throws Exception {
        Path tmp = Files.createTempDirectory("safedelivery-auth-test");
        Path db = tmp.resolve("auth-test.db");
        UUID playerUuid = UUID.randomUUID();
        HubStore store = new HubStore(db);
        try {
            store.loadOrCreate(playerUuid, "PairTester");
            PairingAuthManager auth = new PairingAuthManager(store, 300_000L, 30L * 24L * 3600L * 1000L);

            String pairCode = auth.issuePairCode(playerUuid);
            if (!pairCode.startsWith("QD-")) {
                throw new AssertionError("Unexpected pair code format: " + pairCode);
            }
            PairTokenResult issued = auth.exchangePairCode(pairCode);
            if (issued == null || !playerUuid.equals(issued.owner())) {
                throw new AssertionError("Expected successful pair code exchange");
            }
            // Single-use check: second exchange must fail
            if (auth.exchangePairCode(pairCode) != null) {
                throw new AssertionError("Pair code must be single-use");
            }
            // Verify raw Bearer token resolves to owner while DB contains only SHA-256 hash
            if (!playerUuid.equals(auth.verifyBearerToken(issued.bearerToken()))) {
                throw new AssertionError("Bearer token verification failed");
            }
            if (auth.verifyBearerToken("invalid-bearer-token") != null) {
                throw new AssertionError("Invalid bearer token must fail verification");
            }
            if (auth.revokePlayerTokens(playerUuid) != 1 || auth.verifyBearerToken(issued.bearerToken()) != null) {
                throw new AssertionError("Token revocation check failed");
            }
        } finally {
            store.flushAndClose();
            Files.walk(tmp).sorted((a, b) -> b.compareTo(a)).forEach(p -> {
                try {
                    Files.deleteIfExists(p);
                } catch (IOException ignored) {}
            });
        }
        System.out.println("SAFE_DELIVERY_AUTH_TESTS_PASSED");
    }
}
