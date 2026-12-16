package org.qiandengji.hudpilot;

import city.qideng.session.Session;
import io.papermc.paper.dialog.Dialog;
import io.papermc.paper.registry.data.dialog.ActionButton;
import io.papermc.paper.registry.data.dialog.DialogBase;
import io.papermc.paper.registry.data.dialog.action.DialogAction;
import io.papermc.paper.registry.data.dialog.body.DialogBody;
import io.papermc.paper.registry.data.dialog.type.DialogType;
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
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickCallback;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Bukkit;
import org.bukkit.Material;
import org.bukkit.Sound;
import org.bukkit.World;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.PlayerInventory;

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
    private final Map<UUID, RecycleQuote> quotesByPlayer = new ConcurrentHashMap<>();
    private final Map<UUID, UUID> dialogTokens = new ConcurrentHashMap<>();
    private final SecureRandom rng = new SecureRandom();

    SkyRecycle(SkyCity plugin, World sky, HubStore store, SkyGear gear) {
        this.plugin = plugin;
        this.sky = sky;
        this.store = store;
        this.gear = gear;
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
        store.loadOrCreate(p.getUniqueId(), p.getName());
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
                "✦ 原子回收报价 [%s]：%d 格物资共估价 %d 灯币（60 秒有效）。输入 /sky recycle confirm %s 确认结算。",
                quoteId, quoted.size(), totalCoins, quoteId), NamedTextColor.GOLD)
                .append(Component.text(" 〔确认回收〕", NamedTextColor.GREEN)
                        .clickEvent(ClickEvent.runCommand("/sky recycle confirm " + quoteId))));
        openConfirmDialog(p, quoteId, quoted, totalCoins);
    }

    private void openConfirmDialog(Player p, String quoteId, List<QuotedSlot> quoted, int totalCoins) {
        UUID id = p.getUniqueId();
        UUID token = UUID.randomUUID();
        dialogTokens.put(id, token);

        StringBuilder lines = new StringBuilder();
        lines.append("报价单号：").append(quoteId).append("（60 秒有效）\n");
        lines.append("待回收格数：").append(quoted.size()).append(" 格  |  预计入账：+").append(totalCoins).append(" 灯币\n");
        int preview = Math.min(4, quoted.size());
        for (int i = 0; i < preview; i++) {
            QuotedSlot qs = quoted.get(i);
            lines.append("· 格").append(qs.slot() + 1).append(" ").append(qs.material().name())
                    .append(" ×").append(qs.amount()).append(" -> ").append(qs.coins()).append(" 币\n");
        }
        if (quoted.size() > preview) {
            lines.append("· 其余 ").append(quoted.size() - preview).append(" 格物资已计入 SHA-256 锁定清单\n");
        }
        lines.append("红线保护：快捷栏、绿宝石及任何带自定义标签/附魔物品绝不触碰。");

        List<ActionButton> buttons = List.of(
                dialogButton(id, token, "确认回收 (+" + totalCoins + " 灯币)", () -> confirmQuote(p, quoteId)),
                dialogButton(id, token, "取消", () -> {
                    quotesByPlayer.remove(id);
                    p.sendMessage("已取消本次物资回收报价。");
                }));
        p.showDialog(Dialog.create(factory -> factory.empty()
                .base(DialogBase.builder(Component.text("巴顿工坊 · 原子物资回收确认", NamedTextColor.GOLD))
                        .pause(false).canCloseWithEscape(true)
                        .body(List.of(
                                DialogBody.item(ItemStack.of(Material.HOPPER), null, false, false, 24, 24),
                                DialogBody.plainMessage(Component.text(lines.toString()), 300)))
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
        for (QuotedSlot qs : quote.items()) {
            ItemStack live = inv.getItem(qs.slot());
            if (isProtected(live) || !slotHash(qs.slot(), live).equals(qs.sha256Hex())) {
                quotesByPlayer.remove(id, quote);
                dialogTokens.remove(id);
                p.playSound(p, Sound.BLOCK_NOTE_BLOCK_BASS, 0.7f, 0.7f);
                p.sendMessage(Component.text(
                        "背包内容在报价后发生变动（SHA-256 校验未通过），本次回收已原子回滚！",
                        NamedTextColor.RED));
                return;
            }
        }

        if (!quotesByPlayer.remove(id, quote)) {
            return;
        }
        dialogTokens.remove(id);

        HubStore.CurrencyTxStatus tx = store.applyCurrencyDeltaAtomic(
                id,
                quote.totalCoins(),
                0,
                "atomic_recycle:" + quote.quoteId(),
                "recycle:" + quote.quoteId());
        if (tx != HubStore.CurrencyTxStatus.SUCCESS) {
            p.sendMessage(Component.text("回收结算状态异常 (" + tx + ")，背包物品未扣除。", NamedTextColor.RED));
            return;
        }

        for (QuotedSlot qs : quote.items()) {
            inv.setItem(qs.slot(), null);
        }
        p.updateInventory();
        p.playSound(p, Sound.ENTITY_EXPERIENCE_ORB_PICKUP, 0.8f, 1.3f);
        p.sendMessage(Component.text(String.format(Locale.ROOT,
                "✦ 原子回收完成 [%s]：已安全结算 %d 格物资，入账 +%d 灯币！",
                quote.quoteId(), quote.items().size(), quote.totalCoins()), NamedTextColor.GREEN));
    }
}
