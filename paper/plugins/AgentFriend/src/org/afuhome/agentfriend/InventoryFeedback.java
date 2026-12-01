package org.afuhome.agentfriend;

import com.google.gson.*;
import java.util.*;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import org.bukkit.*;
import org.bukkit.entity.Player;
import org.bukkit.event.*;
import org.bukkit.event.entity.EntityPickupItemEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerItemHeldEvent;
import org.bukkit.event.player.PlayerAttemptPickupItemEvent;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryCloseEvent;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.inventory.ItemStack;

/** Read the action player's actual inventory; successful player gifts get private receipts only. */
final class InventoryFeedback implements Listener {
    private final AgentFriendPlugin plugin;
    private final ItemIdentity identity;
    private final InventoryTidy tidy;
    InventoryTidy tidy(){return tidy;}
    private final Map<UUID, Long> refreshed = new HashMap<>();
    private final Map<UUID, List<Gift>> pending = new HashMap<>();
    private final Map<UUID, Set<String>> explained = new HashMap<>();
    private final Set<UUID> scheduled = new HashSet<>();
    private final Map<UUID, StorageNotice> storageNotices = new HashMap<>();
    private static final int LOW_FREE_SLOTS = 3;
    private static final long NOTICE_INTERVAL_MS = 60_000;
    private static final Set<Material> PLAIN_SURPLUS=Set.of(Material.COBBLESTONE,Material.COBBLED_DEEPSLATE,
            Material.DIRT,Material.STONE,Material.ANDESITE,Material.DIORITE,Material.GRANITE,
            Material.WHEAT_SEEDS,Material.ROTTEN_FLESH);
    private record Gift(UUID giver, ItemStack item, int amount, int beforeCount, EntityPickupItemEvent event) {}
    private record StorageNotice(long sentAt, boolean full) {}
    private final InventoryBatch batch;
    private final NumenBackpack numenBackpack;
    InventoryFeedback(AgentFriendPlugin plugin) {
        this.plugin = plugin; identity = new ItemIdentity(plugin);tidy=new InventoryTidy(plugin);batch=new InventoryBatch(plugin);
        numenBackpack = new NumenBackpack(plugin);
        Bukkit.getPluginManager().registerEvents(this, plugin);
        for (Player player : Bukkit.getOnlinePlayers()) scheduleNotice(player, 80L);
    }
    void adminTidy(org.bukkit.command.CommandSender sender,String[] args) {
        if(args.length<3){sender.sendMessage("mycli admin inventorytidy <原在线角色UUID> [stash|auto on|off|status] [--dry-run] [--discard-common]");return;}
        try {
            UUID id=UUID.fromString(args[2]);Player p=org.bukkit.Bukkit.getPlayer(id);
            if(p==null){sender.sendMessage("[player_unavailable] 原角色未在线；不生成或接管替代身体。");return;}
            String[] command=new String[args.length-1];command[0]="inventory";command[1]="tidy";System.arraycopy(args,3,command,2,args.length-3);
            tidy.operator(p,command,sender);
        }catch(IllegalArgumentException invalid){sender.sendMessage("[invalid_uuid] 必须使用核对过的原角色UUID，未修改物品。");}
    }
    void command(Player p, String[] args) {
        String action = args.length > 1 ? args[1].toLowerCase(Locale.ROOT) : "status";
        if (action.equals("backpack")) { numenBackpack.command(p,args); return; }
        if (InventoryBatch.ACTIONS.contains(action)) { batch.command(p, args); return; }
        if (plugin.isObserver(p)) { p.sendMessage("§e【随身背包】这是观战账号；请在附身角色自己的连接上查询。观战画面展示该角色的物品，不是观战账号的存档。"); return; }
        if(action.equals("tidy")){tidy.command(p,args);return;}
        if (action.equals("item") || action.equals("物品")) { inspect(p, args); return; }
        if (!Set.of("status", "refresh", "状态", "刷新").contains(action)) {
            p.sendMessage("§e用 /mycli inventory 查随身背包；clean 清理普通杂物，store 存个人箱，donate 捐共享箱；可加 --dry-run。refresh 同步显示；item <0–35|hand> 查物品用法。54格大背包需另行打开；免费查个人箱余量和分类用 " + PersonalStashOverview.COMMAND + "。"); return;
        }
        if (action.equals("refresh") || action.equals("刷新")) {
            long now = System.currentTimeMillis();
            if (now - refreshed.getOrDefault(p.getUniqueId(), 0L) < 2000) { p.sendMessage("§e刚刚已同步，请等2秒再查；若仍不一致，把物品名称和槽位告知服主。"); return; }
            refreshed.put(p.getUniqueId(), now); p.updateInventory();
        }
        List<JsonObject> rows = new ArrayList<>(); int empty = 0;
        ItemStack[] items = p.getInventory().getStorageContents();
        for (int slot = 0; slot < items.length; slot++) {
            ItemStack item = items[slot]; if (item == null || item.getType().isAir()) { empty++; continue; }
            JsonObject row = new JsonObject(); row.addProperty("slot", slot); row.addProperty("windowSlot", slot < 9 ? 36 + slot : slot);
            row.addProperty("location", slot < 9 ? "快捷栏第" + (slot + 1) + "格" : "随身背包第" + (slot - 8) + "格");
            row.addProperty("id", item.getType().getKey().toString()); row.addProperty("amount", item.getAmount());
            identity.describe(item).append(row, false); ItemAppearances.appendDescription(item, row); rows.add(row);
        }
        p.sendMessage("§b【服务器随身背包】" + rows.size() + "格有物品，" + empty + "格空位；含快捷栏，不含54格大背包、任务物品袋和个人奖励箱。显示不一致用 /mycli inventory refresh；收到装备也请查看快捷栏。");
        if (empty == 0 && canAdviseStorage(p)) storageHint(p, 0, false, false);
        else p.sendMessage("§7免费查看个人箱的武器、防具、消耗品与剩余格数：" + PersonalStashOverview.COMMAND);
        // Prismarine-chat messagestr is limited to 4096 characters. Send complete
        // bounded pages, retaining schemaVersion/id/amount/slot fields for clients.
        List<List<JsonObject>> pages = new ArrayList<>(); List<JsonObject> batch = new ArrayList<>(); int chars = 0;
        for (JsonObject row : rows) {
            int length = row.toString().length() + 1;
            if (!batch.isEmpty() && (batch.size() >= 8 || chars + length > 2800)) { pages.add(List.copyOf(batch)); batch.clear(); chars = 0; }
            batch.add(row); chars += length;
        }
        if (!batch.isEmpty() || pages.isEmpty()) pages.add(List.copyOf(batch));
        for (int page = 0; page < pages.size(); page++) {
            JsonObject out = new JsonObject(); out.addProperty("schemaVersion", 1); out.addProperty("playerUuid", p.getUniqueId().toString());
            out.addProperty("owner", p.getName()); out.addProperty("scope", "player_inventory"); out.addProperty("language", "zh-CN");
            out.addProperty("page", page + 1); out.addProperty("pages", pages.size()); out.addProperty("totalItems", rows.size());
            out.addProperty("freeStorageSlots", empty); out.addProperty("namePolicy", "name_is_display_baseId_is_material");
            JsonArray itemsOnPage = new JsonArray(); pages.get(page).forEach(itemsOnPage::add); out.add("items", itemsOnPage);
            p.sendMessage("MC_INVENTORY " + out);
        }
        showKnown(p, false);
    }
    private void inspect(Player p, String[] args) {
        int slot;
        try { slot = args.length == 3 && args[2].equalsIgnoreCase("hand") ? p.getInventory().getHeldItemSlot()
                : args.length == 3 ? Integer.parseInt(args[2]) : -1; } catch (NumberFormatException invalid) { slot = -1; }
        if (slot < 0 || slot > 35) { p.sendMessage("§e用 /mycli inventory item <0–35|hand> 查本人随身物品；先 inventory 查槽位，快捷栏为0–8。"); return; }
        ItemStack item = p.getInventory().getItem(slot);
        JsonObject out = new JsonObject(); out.addProperty("schemaVersion", 1); out.addProperty("slot", slot);
        out.addProperty("owner", p.getName());
        if (item == null || item.getType().isAir()) {
            out.addProperty("status", "empty"); p.sendMessage("§e这个随身槽位为空；/mycli inventory 查有物品的槽位。");
        } else {
            var description = identity.describe(item);
            out.addProperty("status", "ok"); out.addProperty("id", description.baseId()); out.addProperty("amount", item.getAmount()); description.append(out, true);
            ItemAppearances.appendDescription(item, out);
            p.sendMessage("§b【物品说明】槽位" + slot + "：" + description.name() + " ×" + item.getAmount()
                    + (description.serverItem() ? "；" + description.usage() : description.lore().isEmpty() ? "" : "；" + String.join("；", description.lore())));
            p.sendMessage("§7物品名称为「" + description.name() + "」；基础材质ID " + description.baseId() + " 用于协议识别。识别特色道具请读名称、说明和服务器标识。");
        }
        p.sendMessage("MC_ITEM " + out);
    }
    private void scheduleNotice(Player p, long delay) {
        UUID id = p.getUniqueId(); if (!scheduled.add(id)) return;
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            scheduled.remove(id);
            if (!p.isOnline() || plugin.isObserver(p)) return;
            showKnown(p, true);
            if (!tidy.queueAuto(p)) remindNearFull(p);
        }, delay);
    }
    private void showKnown(Player p, boolean onlyNew) {
        Set<String> seen = explained.computeIfAbsent(p.getUniqueId(), ignored -> new HashSet<>());
        Set<String> shown = new HashSet<>(); List<String> lines = new ArrayList<>();
        for (int slot = 0; slot < 36; slot++) {
            ItemStack item = p.getInventory().getItem(slot); if (item == null || item.getType().isAir()) continue;
            var description = identity.describe(item);
            if (!description.serverItem() || !shown.add(description.customId()) || onlyNew && seen.contains(description.customId())) continue;
            seen.add(description.customId()); lines.add("槽位" + slot + "「" + description.name() + "」：" + description.usage());
        }
        if (!lines.isEmpty()) p.sendMessage("§b【特色道具】§f" + String.join("\n", lines));
    }
    @EventHandler public void join(PlayerJoinEvent event) { scheduleNotice(event.getPlayer(), 80L); }
    @EventHandler(ignoreCancelled = true) public void held(PlayerItemHeldEvent event) { scheduleNotice(event.getPlayer(), 1L); }
    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true) public void click(InventoryClickEvent event) {
        if (event.getWhoClicked() instanceof Player p) scheduleNotice(p, 1L);
    }
    @EventHandler public void close(InventoryCloseEvent event) {
        if (event.getPlayer() instanceof Player p) scheduleNotice(p, 1L);
    }
    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void blockedPickup(PlayerAttemptPickupItemEvent event) {
        Player p=event.getPlayer();
        if(plugin.isObserver(p)||event.getRemaining()<1)return;
        // No world scan or forced inventory refresh; do not cancel natural pickup.
        ItemStack item=event.getItem().getItemStack();
        if(item==null||item.getType().isAir())return;
        if (canAdviseStorage(p) && !tidy.queueAuto(p)) storageHint(p, 0, true, true);
    }
    private boolean canAdviseStorage(Player player) {
        return player.isOnline() && !player.isDead() && !plugin.isObserver(player) && !plugin.isDowned(player)
                && !plugin.pvpParticipant(player)
                && (player.getGameMode() == GameMode.SURVIVAL || player.getGameMode() == GameMode.ADVENTURE);
    }
    private void remindNearFull(Player player) {
        InventoryType top = player.getOpenInventory().getTopInventory().getType();
        if (!canAdviseStorage(player) || !plugin.isRegisteredAgent(player)
                || top != InventoryType.CRAFTING && top != InventoryType.PLAYER) return;
        int free = 0;
        for (ItemStack item : player.getInventory().getStorageContents()) {
            if ((item == null || item.getType().isAir()) && ++free > LOW_FREE_SLOTS) return;
        }
        storageHint(player, free, false, true);
    }
    private void storageHint(Player player, int free, boolean pickupBlocked, boolean automatic) {
        UUID id = player.getUniqueId();
        boolean full = free == 0;
        long now = System.currentTimeMillis();
        StorageNotice recent = storageNotices.get(id);
        if (automatic && recent != null && now - recent.sentAt() < NOTICE_INTERVAL_MS
                && (!full || recent.full())) return;
        storageNotices.values().removeIf(notice -> now - notice.sentAt() >= NOTICE_INTERVAL_MS);
        storageNotices.put(id, new StorageNotice(now, full));

        var snapshot = plugin.dungeon().stashSnapshot(id);
        var overview = plugin.dungeon().stashOverview(id, snapshot);
        boolean writesBlocked = plugin.inventoryTidy().stashWritesBlocked(id);
        String deposit = writesBlocked ? null : suggestedDeposit(player, snapshot);
        String next;
        if (deposit != null) {
            next = "建议 /mycli inventory store，整批成功远程存入只耗2魔力。若只存一类，"+deposit+"。";
        } else if (writesBlocked) {
            next = "个人箱存盘待核对，可以先查询。";
        } else if (overview.freeSlots() == 0) {
            next = "先用 " + InventoryTidy.STASH_PREVIEW + " 预览能释放的箱格。";
        } else {
            next = "用 /mycli inventory store --dry-run 查看可存物资。多个快捷栏放着同类普通材料时，/mycli help inventory store 可查按材料指定随身保留数量的用法。";
        }
        String warning = pickupBlocked ? "物品未全部装入背包。" : full ? "随身没有空槽。" : "随身背包只剩 " + free + " 格。";
        player.sendMessage("§e" + (full ? "【inventory_full】" : "【背包快满】") + warning + overview.text() + " " + next + " 清杂物 /mycli inventory clean，捐余物 /mycli inventory donate；均可加 --dry-run。");
        player.sendMessage(Component.text("【查看个人箱汇总】 " + PersonalStashOverview.COMMAND)
                .clickEvent(ClickEvent.runCommand(PersonalStashOverview.COMMAND)));
        if (full && deposit == null) {
            player.sendMessage(Component.text("【合并背包】 ")
                    .clickEvent(ClickEvent.runCommand("/mycli inventory tidy"))
                    .append(Component.text("【装备回收】")
                            .clickEvent(ClickEvent.runCommand("/mycli trade recycle menu"))));
        }
    }
    private String suggestedDeposit(Player player, PagedPersonalStash.Snapshot snapshot) {
        // Main inventory first; never nominate held, named, bound or custom gear.
        for (int index = 0; index < 36; index++) {
            int slot = (index + 9) % 36;
            ItemStack item = player.getInventory().getItem(slot);
            if (slot == player.getInventory().getHeldItemSlot() || item == null || item.getAmount() <= 0
                    || !PLAIN_SURPLUS.contains(item.getType()) || item.hasItemMeta() || plugin.isSoulbound(item)) continue;
            int amount = Math.min(64, Math.min(item.getAmount(), snapshot.roomFor(item)));
            if (amount > 0) {
                return "可先存「" + identity.describe(item).name() + "」×" + amount
                        + (amount < item.getAmount() ? "（本次只能存入部分）" : "")
                        + "，用 /mycli arena stash putslot " + slot + " " + amount;
            }
        }
        return null;
    }
    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void pickup(EntityPickupItemEvent event) {
        if (!(event.getEntity() instanceof Player p) || plugin.isObserver(p)) return;
        scheduleNotice(p, 1L);
        UUID giver = event.getItem().getThrower();
        if (giver == null || giver.equals(p.getUniqueId())) return;
        // Paper 1.20.6 sets the event stack to the amount that fits; remaining is already excluded.
        int amount = event.getItem().getItemStack().getAmount();
        if (amount <= 0) return;
        UUID id = p.getUniqueId(); boolean first = !pending.containsKey(id);
        List<Gift> gifts = pending.computeIfAbsent(id, ignored -> new ArrayList<>());
        ItemStack sample = event.getItem().getItemStack().clone();
        if (gifts.size() < 64) gifts.add(new Gift(giver, sample, amount, count(p, sample), event));
        if (first) Bukkit.getScheduler().runTask(plugin, () -> {
            List<Gift> received = pending.remove(id); Player receiver = Bukkit.getPlayer(id);
            if (received == null || receiver == null || !receiver.isOnline()) return;
            List<Gift> accepted = received.stream().filter(g -> !g.event.isCancelled()
                    && count(receiver, g.item) >= g.beforeCount + g.amount).toList();
            if (accepted.isEmpty()) return;
            // The pickup has committed by the next tick. This only resends native inventory packets.
            receiver.updateInventory();
            for (Gift gift : accepted) {
                Player source = Bukkit.getPlayer(gift.giver); String from = source == null ? "一位玩家" : source.getName();
                String detail = identity.describe(gift.item).name() + " ×" + gift.amount;
                receiver.sendMessage("§a【收到物品】已拾取 " + from + " 丢出的" + detail + "。请查看随身背包和快捷栏；/mycli inventory 可查服务器记录。");
                if (source != null) source.sendMessage("§a【交物确认】" + receiver.getName() + " 已拾取你丢出的" + detail + "。");
            }
        });
    }
    private static int count(Player player, ItemStack sample) {
        return Arrays.stream(player.getInventory().getContents()).filter(Objects::nonNull)
                .filter(sample::isSimilar).mapToInt(ItemStack::getAmount).sum();
    }
    @EventHandler public void quit(PlayerQuitEvent event) {
        UUID id = event.getPlayer().getUniqueId(); refreshed.remove(id); explained.remove(id); scheduled.remove(id);
        tidy.forget(id);
    }
}
