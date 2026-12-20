package org.qiandengji.hudpilot;

import city.qideng.session.Session;
import io.papermc.paper.dialog.Dialog;
import io.papermc.paper.registry.data.dialog.ActionButton;
import io.papermc.paper.registry.data.dialog.DialogBase;
import io.papermc.paper.registry.data.dialog.action.DialogAction;
import io.papermc.paper.registry.data.dialog.body.DialogBody;
import io.papermc.paper.registry.data.dialog.type.DialogType;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickCallback;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Bukkit;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.Sound;
import org.bukkit.World;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.PlayerInventory;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.scheduler.BukkitRunnable;

/**
 * Atomic, SHA-256 verified vanilla resource recycling inside qideng:sky.
 * Strictly rejects emeralds (QidengGuild overworld currency), temporary loadouts,
 * hotbar items, and any item with custom metadata/components.
 */
final class SkyRecycle implements Listener {
    private static final long QUOTE_TTL_MS = 60_000L;

    private record QuotedSlot(int slot, Material material, int amount, String sha256Hex, int coins) {}
    private record RecycleQuote(String quoteId, UUID uuid, List<QuotedSlot> items, int totalCoins, long expiresAtMs) {}

    private final SkyCity plugin;
    private final World sky;
    private final HubStore store;
    private final SkyGear gear;
    private final NamespacedKey stampKey;
    private final Map<UUID, RecycleQuote> quotesByPlayer = new ConcurrentHashMap<>();
    private final Map<UUID, UUID> dialogTokens = new ConcurrentHashMap<>();
    private final SecureRandom rng = new SecureRandom();

    SkyRecycle(SkyCity plugin, World sky, HubStore store, SkyGear gear) {
        this.plugin = plugin;
        this.sky = sky;
        this.store = store;
        this.gear = gear;
        stampKey = new NamespacedKey(plugin, "recycle_receipt");
    }

    void clear(Player p) {
        if (p == null) return;
        UUID id = p.getUniqueId();
        quotesByPlayer.remove(id);
        dialogTokens.remove(id);
    }

    @EventHandler public void quit(PlayerQuitEvent e) { clear(e.getPlayer()); }
    @EventHandler public void world(PlayerChangedWorldEvent e) {
        if (e.getFrom() == sky) clear(e.getPlayer());
    }
    @EventHandler public void death(PlayerDeathEvent e) { clear(e.getEntity()); }

    @EventHandler public void join(PlayerJoinEvent e) {
        Player p = e.getPlayer();
        if (!p.getPersistentDataContainer().has(stampKey)) return;
        new BukkitRunnable() {
            @Override public void run() {
                if (!p.isOnline() || Bukkit.getPlayer(p.getUniqueId()) != p) {
                    cancel();
                    return;
                }
                if (!Session.ready(p) || p.isDead()) return;
                cancel();
                recover(p);
            }
        }.runTaskTimer(plugin, 10L, 20L);
    }

    private String stamp(Player p) {
        return p.getPersistentDataContainer().get(stampKey, PersistentDataType.STRING);
    }

    // The inventory and this stamp are persisted in the same player snapshot.
    // A prepared receipt alone is never proof that the player surrendered items.
    private boolean pay(Player p, String receipt, int coins) {
        try {
            p.saveData();
            if (!SavedRecycleReceipt.matches(Bukkit.getServer().getLevelDirectory(), p.getUniqueId(),
                    stampKey.toString(), receipt)) throw new IOException("No matching persisted receipt");
            if (store.settleRecycle(p.getUniqueId(), receipt, coins) != HubStore.CurrencyTxStatus.SUCCESS)
                throw new IllegalStateException("Recycle payment not acknowledged");
            return true;
        } catch (IOException | RuntimeException ex) {
            // The commit outcome may be uncertain. Never hand items back, debit a
            // second time, or erase the stamp. Reconcile against SQLite next time.
            plugin.getLogger().warning("Recycle awaiting reconciliation " + receipt + " (" + ex.getClass().getSimpleName() + ")");
            p.sendMessage(Component.text("回收凭据待结算，请重新登录或再次打开回收台核账，无需再次交付物资。", NamedTextColor.GOLD));
            return false;
        }
    }

    /** True only if the caller may start a new exchange. No inventory writes on replay. */
    private boolean recover(Player p) {
        if (!p.isOnline() || p != Bukkit.getPlayer(p.getUniqueId()) || !Session.ready(p)) return false;
        try {
            UUID id = p.getUniqueId();
            store.loadOrCreate(id, p.getName());
            HubStore.RecycleState state = store.recycleState(id);
            String current = stamp(p);
            if (Objects.equals(current, state.paid())) return true;
            if (current == null || !current.equals(state.pending())) {
                p.sendMessage(Component.text("回收凭据与上次结算不一致，请联系管理员核对存档。", NamedTextColor.RED));
                return false;
            }
            if (pay(p, current, state.coins())) {
                p.sendMessage(Component.text("回收补账完成，已入账 +" + state.coins() + " 灯币。", NamedTextColor.GREEN));
            }
        } catch (RuntimeException ex) {
            plugin.getLogger().warning("Could not check recycle receipt: " + ex.getClass().getSimpleName());
            p.sendMessage(Component.text("回收台暂时无法核账，请稍后重试。", NamedTextColor.RED));
        }
        return false;
    }

    static boolean isProtected(ItemStack item) {
        if (item == null || item.isEmpty()) return true;
        if (SkyGear.isTempItem(item)) return true;
        Material mat = item.getType();
        // Reject emeralds (overworld guild currency) and anything carrying custom ItemMeta/PDC/lore.
        if (mat == Material.EMERALD || mat == Material.EMERALD_BLOCK) return true;
        if (item.hasItemMeta()) return true;
        return unitValue(mat) <= 0;
    }

    static int unitValue(Material mat) {
        return switch (mat) {
            case DIAMOND, AMETHYST_CLUSTER -> 14;
            case GOLD_INGOT, RAW_GOLD, GOLD_ORE, DEEPSLATE_GOLD_ORE -> 8;
            case IRON_INGOT, RAW_IRON, IRON_ORE, DEEPSLATE_IRON_ORE -> 5;
            case COPPER_INGOT, RAW_COPPER, COPPER_ORE, DEEPSLATE_COPPER_ORE,
                    AMETHYST_SHARD, LAPIS_LAZULI, REDSTONE,
                    COD, SALMON, TROPICAL_FISH, PUFFERFISH -> 3;
            case COAL, CHARCOAL, WHEAT, CARROT, POTATO, BEETROOT,
                    SWEET_BERRIES, SUGAR_CANE, CLAY_BALL, GLOWSTONE_DUST,
                    COBBLESTONE, COBBLED_DEEPSLATE, SAND, GRAVEL -> 1;
            default -> 0;
        };
    }

    private static String slotHash(int slot, ItemStack item) {
        byte[] raw = item.serializeAsBytes();
        String payload = slot + "|" + item.getType().name() + "|" + item.getAmount() + "|"
                + Base64.getEncoder().encodeToString(raw);
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(payload.getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder(digest.length * 2);
            for (byte b : digest) {
                hex.append(String.format(Locale.ROOT, "%02x", b));
            }
            return hex.toString();
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException("SHA-256 unavailable", ex);
        }
    }

    void command(Player p, String[] args) {
        if (!Session.ready(p) || p.getWorld() != sky || p.isDead() || plugin.returning(p)) return;
        if (gear.hasActiveSession(p)) {
            p.sendMessage("体验装启用期间请先收起装备再使用物资回收。");
            return;
        }
        if (args.length == 1) {
            createQuote(p);
        } else if (args.length == 3 && args[1].equalsIgnoreCase("confirm")) {
            confirmQuote(p, args[2]);
        } else if (args.length == 2 && args[1].equalsIgnoreCase("cancel")) {
            clear(p);
            p.sendMessage("已取消本次物资回收报价。");
        } else {
            p.sendMessage("用法：/sky recycle 生成报价，或 /sky recycle confirm <报价编号> 确认回收。");
        }
    }

    void createQuote(Player p) {
        if (!Session.ready(p) || p.getWorld() != sky || p.isDead() || plugin.returning(p)) return;
        if (gear.hasActiveSession(p)) {
            p.sendMessage("体验装启用期间请先收起装备再使用物资回收。");
            return;
        }
        if (!recover(p)) return;
        PlayerInventory inv = p.getInventory();
        List<QuotedSlot> quoted = new ArrayList<>();
        int totalCoins = 0;

        // Scan only main inventory slots 9..35; never touch hotbar 0..8, armor, or offhand.
        for (int slot = 9; slot < 36; slot++) {
            ItemStack item = inv.getItem(slot);
            if (isProtected(item)) continue;
            int value = unitValue(item.getType()) * item.getAmount();
            if (value <= 0) continue;
            quoted.add(new QuotedSlot(slot, item.getType(), item.getAmount(), slotHash(slot, item), value));
            totalCoins += value;
        }

        if (quoted.isEmpty()) {
            clear(p);
            p.sendMessage(Component.text(
                    "主背包（第 10–36 格）暂无可回收的原版基础物资；快捷栏、绿宝石与定制/附魔物品均受保护。",
                    NamedTextColor.GRAY));
            return;
        }

        String quoteId = "RQ-" + String.format(Locale.ROOT, "%06X", rng.nextInt(0x1000000));
        long expiresAt = System.currentTimeMillis() + QUOTE_TTL_MS;
        quotesByPlayer.put(p.getUniqueId(), new RecycleQuote(quoteId, p.getUniqueId(), List.copyOf(quoted), totalCoins, expiresAt));

        p.playSound(p, Sound.BLOCK_AMETHYST_BLOCK_CHIME, 0.7f, 1.3f);
        p.sendMessage(Component.text(String.format(Locale.ROOT,
                "✦ 巴顿的回收报价 [%s]  ·  %d 格物资可换 %d 灯币，60 秒内有效。",
                quoteId, quoted.size(), totalCoins), NamedTextColor.GOLD)
                .append(Component.text(" 〔确认回收〕", NamedTextColor.GREEN)
                        .clickEvent(ClickEvent.runCommand("/sky recycle confirm " + quoteId))));
        openConfirmDialog(p, quoteId, quoted, totalCoins);
    }

    private void openConfirmDialog(Player p, String quoteId, List<QuotedSlot> quoted, int totalCoins) {
        UUID id = p.getUniqueId();
        UUID token = UUID.randomUUID();
        dialogTokens.put(id, token);

        String title = "巴顿工坊 · 物资回收";
        String summary = "报价 " + quoteId + "  ·  60 秒内有效\n"
                + "共 " + quoted.size() + " 格，可换 " + totalCoins + " 灯币。\n"
                + "请核对下方全部物资。想留下某一组，可先取消，移到快捷栏再询价。";
        List<DialogBody> body = new ArrayList<>(
                SkyUiCards.glazedOrNative(p, title, Material.HOPPER, summary));
        // Keep every quoted slot visible, including when the illustrated header has limited space.
        for (QuotedSlot qs : quoted) {
            body.add(DialogBody.plainMessage(Component.text("第 " + (qs.slot() + 1) + " 格  ", NamedTextColor.GRAY)
                    .append(Component.translatable(qs.material().translationKey()).color(NamedTextColor.WHITE))
                    .append(Component.text(" × " + qs.amount(), NamedTextColor.WHITE))
                    .append(Component.text("   +" + qs.coins() + " 灯币", NamedTextColor.GOLD)), 300));
        }

        List<ActionButton> buttons = List.of(
                dialogButton(id, token, "确认回收 (+" + totalCoins + " 灯币)", () -> confirmQuote(p, quoteId)),
                dialogButton(id, token, "取消", () -> {
                    quotesByPlayer.remove(id);
                    p.sendMessage("已取消本次物资回收报价。");
                }));
        p.showDialog(Dialog.create(factory -> factory.empty()
                .base(DialogBase.builder(Component.text(title, NamedTextColor.GOLD))
                        .pause(false).canCloseWithEscape(true)
                        .body(body)
                        .build())
                .type(DialogType.multiAction(buttons, null, 2))));
    }

    private ActionButton dialogButton(UUID id, UUID token, String label, Runnable action) {
        var click = DialogAction.customClick((view, audience) -> {
            if (!(audience instanceof Player player) || !player.getUniqueId().equals(id)) return;
            if (!plugin.isEnabled()) return;
            Bukkit.getScheduler().runTask(plugin, () -> {
                if (!dialogTokens.remove(id, token) || !Session.ready(player)
                        || player.getWorld() != sky || player.isDead() || plugin.returning(player)) return;
                action.run();
            });
        }, ClickCallback.Options.builder().uses(1).lifetime(Duration.ofSeconds(65)).build());
        return ActionButton.create(Component.text(label), null, 145, click);
    }

    void confirmQuote(Player p, String rawQuoteId) {
        if (!Session.ready(p) || p.getWorld() != sky || p.isDead() || plugin.returning(p)) return;
        if (gear.hasActiveSession(p)) {
            p.sendMessage("体验装启用期间请先收起装备再使用物资回收。");
            return;
        }
        if (rawQuoteId == null || rawQuoteId.isBlank()) {
            p.sendMessage("用法：/sky recycle confirm <报价编号>");
            return;
        }
        UUID id = p.getUniqueId();
        String normId = rawQuoteId.trim().toUpperCase(Locale.ROOT);
        RecycleQuote quote = quotesByPlayer.get(id);
        if (quote == null || !quote.quoteId().equals(normId)) {
            p.sendMessage(Component.text("未找到有效报价单，请先执行 /sky recycle 生成新报价。", NamedTextColor.RED));
            return;
        }
        if (System.currentTimeMillis() > quote.expiresAtMs()) {
            quotesByPlayer.remove(id, quote);
            dialogTokens.remove(id);
            p.sendMessage(Component.text("报价单已超过 60 秒过期，请重新执行 /sky recycle。", NamedTextColor.RED));
            return;
        }

        PlayerInventory inv = p.getInventory();
        ItemStack[] before = new ItemStack[36];
        for (QuotedSlot qs : quote.items()) {
            ItemStack live = inv.getItem(qs.slot());
            if (isProtected(live) || !slotHash(qs.slot(), live).equals(qs.sha256Hex())) {
                quotesByPlayer.remove(id, quote);
                dialogTokens.remove(id);
                p.playSound(p, Sound.BLOCK_NOTE_BLOCK_BASS, 0.7f, 0.7f);
                p.sendMessage(Component.text(
                        "背包内容在报价后发生变动，物资没有扣除。请重新询价。",
                        NamedTextColor.RED));
                return;
            }
            before[qs.slot()] = live.clone();
        }

        if (!quotesByPlayer.remove(id, quote)) {
            return;
        }
        dialogTokens.remove(id);

        if (!recover(p)) return;
        String previous = stamp(p);
        // The short, human-facing quote number is not globally unique.
        String receipt = quote.quoteId() + ":" + UUID.randomUUID();
        try {
            if (!store.prepareRecycle(id, previous, receipt, quote.totalCoins())) {
                p.sendMessage(Component.text("回收台余额或凭据异常，背包物品未扣除。", NamedTextColor.RED));
                return;
            }
        } catch (RuntimeException ex) {
            p.sendMessage(Component.text("回收暂不可用，背包物品未扣除。", NamedTextColor.RED));
            return;
        }

        try {
            for (QuotedSlot qs : quote.items()) inv.setItem(qs.slot(), null);
            for (QuotedSlot qs : quote.items()) {
                ItemStack remaining = inv.getItem(qs.slot());
                if (remaining != null && !remaining.isEmpty())
                    throw new IllegalStateException("Inventory debit not applied");
            }
            p.getPersistentDataContainer().set(stampKey, PersistentDataType.STRING, receipt);
        } catch (RuntimeException failure) {
            if (previous == null) p.getPersistentDataContainer().remove(stampKey);
            else p.getPersistentDataContainer().set(stampKey, PersistentDataType.STRING, previous);
            for (QuotedSlot qs : quote.items()) inv.setItem(qs.slot(), before[qs.slot()]);
            p.sendMessage(Component.text("回收扣除未完成，物品已恢复。", NamedTextColor.RED));
            return;
        }
        if (!pay(p, receipt, quote.totalCoins())) return;
        p.updateInventory();
        p.playSound(p, Sound.ENTITY_EXPERIENCE_ORB_PICKUP, 0.8f, 1.3f);
        p.sendMessage(Component.text(String.format(Locale.ROOT,
                "✦ 回收完成 [%s]  ·  已收取 %d 格物资，入账 +%d 灯币！",
                quote.quoteId(), quote.items().size(), quote.totalCoins()), NamedTextColor.GREEN));
    }
}
