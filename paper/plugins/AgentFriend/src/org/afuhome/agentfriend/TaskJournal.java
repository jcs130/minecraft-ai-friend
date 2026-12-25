package org.afuhome.agentfriend;

import com.google.gson.*;
import java.util.*;
import org.bukkit.Bukkit;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.event.*;
import org.bukkit.event.inventory.*;
import org.bukkit.inventory.*;

/** Own-player journal. Observation never enrolls, pays, verifies or dispatches commands. */
final class TaskJournal implements Listener {
    private final AgentFriendPlugin plugin;
    private record Menu(UUID owner, List<String> ids, String filter, int page) { }
    private final Map<Inventory, Menu> menus = new IdentityHashMap<>();
    TaskJournal(AgentFriendPlugin plugin) {
        this.plugin = plugin;
        Bukkit.getPluginManager().registerEvents(this, plugin);
    }
    static boolean matches(String[] args) {
        List<String> words = Arrays.stream(args).filter(s -> !s.equals("--json")).toList();
        return !words.isEmpty() && (words.getFirst().equalsIgnoreCase("journal")
                || words.size() >= 2 && words.getFirst().equalsIgnoreCase("tasks") && words.get(1).equalsIgnoreCase("overview"));
    }
    private static String text(JsonObject row, String key, String fallback) { return TaskJournalModel.text(row, key, fallback); }
    private static boolean flag(JsonObject row, String key) { return TaskJournalModel.flag(row, key); }
    private void add(List<JsonObject> rows, String group, String system, String id, String title,
                     JsonObject source, String read, String submit) {
        rows.add(TaskJournalModel.item(group, system, id, title, source, read, submit));
    }
    List<JsonObject> rows(Player p) {
        return rows(p, true);
    }
    private List<JsonObject> rows(Player p, boolean withOffers) {
        List<JsonObject> rows = new ArrayList<>();
        JsonObject academy = plugin.skillAssessments().summary(p);
        String examSubmit = text(academy, "nextCommand", "").equals("/mycli guild claim")
                ? "/mycli guild claim" : "/mycli guild exam submit";
        add(rows, "guild", "assessment", text(academy, "examId", "promotion"),
                academy.has("examId") ? "当前实操与晋级" : "公会声望与段位", academy,
                academy.has("examId") ? "/mycli guild exam status" : "/mycli guild exam promotion",
                flag(academy, "canSubmit") ? examSubmit : "");
        JsonObject life = plugin.lifeGuild().taskState(p);
        String lifeId = text(life, "activeId", text(life, "id", ""));
        if (!lifeId.isEmpty()) add(rows, "guild", "contract", lifeId, text(life, "title", "生活委托"), life,
                "/mycli guild status", "/mycli guild claim");
        if (withOffers) {
            for (JsonObject result : plugin.lifeGuild().completionHistory(p)) addHistory(rows, "contract_history", result,
                    text(result, "state", "").equals("completed") ? "/mycli arena stash list" : "/mycli life status");
            for (JsonObject result : GuildContractRuns.history(plugin.getConfig(), p.getUniqueId()))
                addHistory(rows, "contract_history", result, "/mycli journal history");
            for (JsonObject result : plugin.taskMarket().journalHistory(p)) addHistory(rows, "contract_history", result,
                    "/mycli tasks info " + result.get("id").getAsString());
        }
        JsonObject guild = plugin.guild().progressState(p);
        String guildId = text(guild, "activeId", "");
        if (!guildId.isEmpty() && !guildId.equals(lifeId)) {
            if (guild.get("market") instanceof JsonObject market) for (String field : List.of("runId", "stages", "stage", "requiresVerification")) {
                if (market.has(field)) guild.add(field, market.get(field).deepCopy());
            }
            String title = text(guild, "title", "公会委托");
            add(rows, "guild", "contract", guildId, title, guild, "/mycli guild status", "/mycli guild claim");
        }
        JsonObject paused = plugin.taskMarket().pausedState(p);
        if (flag(paused, "present")) {
            paused.addProperty("state", paused.has("errorCode") ? "unavailable" : "paused");
            add(rows, "guild", "contract", text(paused, "id", "paused_record"), text(paused, "title", "暂存委托"),
                    paused, "/mycli tasks status", "");
        }
        if (withOffers && guildId.isEmpty() && lifeId.isEmpty()) addMarketOffers(p, rows);
        if (plugin.playerContracts() != null) for (JsonObject row : plugin.playerContracts().journalRows(p))
            add(rows, "guild", "commission", text(row, "id", "unknown"), text(row, "title", "玩家委托"), row,
                    "/mycli guild commission info " + text(row, "id", ""),
                    flag(row, "isRunner") ? "/mycli guild commission claim " + text(row, "id", "") : "");
        if (plugin.siteDungeons() != null) for (JsonObject row : plugin.siteDungeons().journalRows(p)) {
            String id = text(row, "id", "unknown");
            boolean reward = text(row, "kind", "").equals("reward");
            add(rows, "guild", reward ? "site_reward" : "dungeon", id, text(row, "title", "遗迹攻略"), row,
                    "/mycli dungeon status " + id, reward ? "/mycli dungeon claim " + id : "");
        }
        if (withOffers && plugin.siteDungeons() != null) for (JsonObject row : plugin.siteDungeons().journalHistory(p))
            addHistory(rows, "dungeon_history", row, "/mycli dungeon status " + row.get("id").getAsString());
        JsonObject trial = plugin.dungeon().guidance(p);
        if (flag(trial, "participant") || trial.has("lastOutcome")) {
            if (!flag(trial, "participant") && trial.get("lastOutcome").isJsonObject()) {
                JsonObject last = trial.getAsJsonObject("lastOutcome");
                trial.addProperty("state", TaskJournalModel.trialEnding(last));
                if (last.has("endedAt")) trial.add("endedAt", last.get("endedAt").deepCopy());
                String original = text(last, "runId", text(last, "run", ""));
                if (!original.isEmpty()) trial.addProperty("runId", original);
            }
            add(rows, "guild", "trial", text(trial, "runId", text(trial, "run", "last")), "试炼塔", trial,
                    "/mycli arena status", "");
        }
        for (JsonObject row : plugin.nativeRpg().taskRows(p)) {
            String id = text(row, "id", "unknown");
            add(rows, "guild", "native_task", id, text(row, "title", "职业委托"), row,
                    flag(row,"available") ? "/mycli tasks status " + id : "/mycli tasks status", "/mycli tasks claim " + id);
        }
        if (plugin.worldLife() != null && plugin.worldLife().story() != null) {
            JsonObject story = plugin.worldLife().story().state(p);
            String referenced = text(story, "contractId", "");
            if (flag(story, "enrolled") && !referenced.isEmpty() && (referenced.equals(guildId) || referenced.equals(lifeId))) {
                for (JsonObject item : rows) if (text(item, "sourceSystem", "").equals("contract") && text(item, "sourceId", "").equals(referenced)) {
                    story.add("linkedTaskKey", item.get("taskKey").deepCopy());
                    story.addProperty("nextCommand", "/mycli guild status");
                    break;
                }
            }
            add(rows, "guild", "story", text(story, "chapter", "current"), text(story, "chapterTitle", "主线冒险"), story,
                    "/mycli world story status", "");
        }
        JsonObject lifeSkills = plugin.lifeGuild().skillState(p);
        add(rows, "skills", "skill_progress", "life", "生活技艺熟练度", lifeSkills, "/mycli skills", "");
        JsonObject foundation;
        try { foundation = FoundationGrowth.view(p); }
        catch (RuntimeException unavailable) { foundation = new JsonObject(); foundation.addProperty("available", false); foundation.addProperty("reason", "foundation_unavailable"); }
        JsonObject brief = new JsonObject();
        brief.addProperty("available", flag(foundation, "available"));
        brief.addProperty("authority", "AuraSkills");
        if (foundation.has("skills")) {
            List<String> values = new ArrayList<>();
            for (JsonElement value : foundation.getAsJsonArray("skills")) {
                JsonObject row = value.getAsJsonObject();
                values.add(text(row, "name", text(row, "id", "")) + " " + text(row, "level", "未知"));
            }
            brief.addProperty("nextAction", String.join("、", values));
        }
        add(rows, "skills", "skill_progress", "foundation", "基础熟练度与被动", brief, "/mycli skills", "");
        JsonObject profession = plugin.nativeRpg().professionOverview(p);
        add(rows, "skills", "skill_progress", "profession", "职业、技能、天赋与学习点", profession, "/mycli profession", "");
        for (JsonObject row : plugin.agentEntry().progressRows(p, "training")) {
            if (flag(row, "done")) continue;
            add(rows, "skills", "training", text(row, "id", "practice"), text(row, "title", "特色实练"), row,
                    "/mycli progress training", "");
        }
        return TaskJournalModel.unique(rows);
    }

    private void addHistory(List<JsonObject> rows, String system, JsonObject original, String details) {
        String id = original.get("id").getAsString();
        JsonObject item = TaskJournalModel.item("guild", system, id, text(original, "title", id), original, details, "");
        item.addProperty("itemId", system + ":" + id + ":" + original.get("runId").getAsString());
        rows.add(item);
    }

    private void addMarketOffers(Player player, List<JsonObject> rows) {
        for (var offer : plugin.taskMarket().offers()) {
            if (!plugin.taskMarket().availableOffer(player, offer.id())) continue;
            JsonObject row = new JsonObject();
            row.addProperty("state", "available");
            row.addProperty("nextAction", "当前可接取，由本人确认后领取");
            row.addProperty("acceptCommand", "/mycli guild accept " + offer.id());
            add(rows, "guild", "offer", offer.id(), offer.title(), row, "/mycli tasks info " + offer.id(), "");
        }
    }

    void command(Player p, String[] raw) {
        boolean json = Arrays.asList(raw).contains("--json");
        List<String> args = new ArrayList<>(Arrays.stream(raw).filter(s -> !s.equals("--json")).toList());
        if (!args.isEmpty() && args.getFirst().equalsIgnoreCase("tasks")) args.remove(1);
        if (args.size() > 1 && args.getFirst().equalsIgnoreCase("journal") && args.get(1).equalsIgnoreCase("receipt")) {
            if (args.contains("--help") || args.contains("-h")) {
                AgentCliCatalog.commandHelp(p, raw);
                return;
            }
            if (!json || raw.length != 5 || args.size() != 4 || !TaskJournalModel.marketKey(args.get(2), args.get(3))) {
                plugin.communication().error(p, "INVALID_ARGUMENT", "请指定本人市场委托 ID 和完整原场次。",
                        false, "/mycli journal receipt --help --json");
                return;
            }
            boolean uncertain = DurableConfigStore.historyUncertain(plugin);
            JsonObject receipt = TaskJournalModel.receipt(p.getUniqueId(), args.get(2), args.get(3),
                    plugin.taskMarket().journalHistory(p), uncertain);
            plugin.communication().stamp(p, receipt);
            p.sendMessage("MC_JOURNAL_RECEIPT " + receipt);
            return;
        }
        if (Arrays.stream(raw).anyMatch(s -> s.equals("--help") || s.equals("-h"))) {
            p.sendMessage("/mycli journal [mine|ready|available|history|story|all|guild|skills] [页码] [--json]；journal menu；提交请用当前条目的 journalSubmitCommand。查询不接单、不领奖。");
            return;
        }
        if (args.size() == 3 && args.get(1).equalsIgnoreCase("submit")) {
            if(json){plugin.communication().error(p,"UNSUPPORTED_FORMAT","提交沿用原生领域回执，本次未执行；去掉--json后由你确认。",false,"/mycli journal");return;}
            submit(p, args.get(2)); return;
        }
        boolean gui = args.size() > 1 && args.get(1).equalsIgnoreCase("menu");
        String filter = args.size() > 1 && !gui ? args.get(1).toLowerCase(Locale.ROOT) : gui || !json ? "mine" : "all";
        int page = 1;
        try {
            if (args.size() > (gui ? 4 : 3)) throw new IllegalArgumentException("arguments");
            if (gui && args.size() > 2) filter = args.get(2).toLowerCase(Locale.ROOT);
            if (args.size() > (gui ? 3 : 2)) page = Integer.parseInt(args.get(gui ? 3 : 2));
            List<JsonObject> owned = rows(p);
            JsonObject out;
            if (!gui && filter.equals("story") && plugin.worldLife() != null && plugin.worldLife().story() != null) {
                out = TaskJournalModel.treePage(plugin.worldLife().story().journalTree(p), TaskJournalModel.page(owned, filter, 1), page);
            } else out = TaskJournalModel.page(owned, filter, page);
            out.addProperty("subjectUuid", p.getUniqueId().toString()); out.addProperty("scope", "self");
            out.addProperty("availableScope", "mainline_and_eligible_market");
            out.addProperty("historyScope", "native_records_in_journal");
            out.addProperty("storageUncertain", DurableConfigStore.historyUncertain(plugin));
            plugin.communication().stamp(p, out);
            if (gui) { menu(p, out, filter, page); return; }
            if (json) {
                String line = "MC_JOURNAL " + out;
                if (TaskJournalModel.wireBytes(line) > TaskJournalModel.MAX_WIRE_BYTES) {
                    plugin.communication().error(p, "JOURNAL_PAYLOAD_TOO_LARGE", "任务页过长，已保留原任务记录，请联系服主。", false, "/mycli journal mine --json");
                } else p.sendMessage(line);
                return;
            }
            p.sendMessage("§6【任务中心】第 " + page + "/" + out.get("pages") + " 页");
            p.sendMessage("§e" + summary(out));
            if (out.get("tree") instanceof JsonObject tree) for (JsonElement value : tree.getAsJsonArray("nodes")) {
                JsonObject node = value.getAsJsonObject();
                p.sendMessage("§e" + text(node, "title", "主线") + " · " + text(node, "state", "") + " §7" + text(node, "detailsCommand", ""));
            }
            for (JsonElement value : out.getAsJsonArray("items")) {
                JsonObject row = value.getAsJsonObject();
                p.sendMessage("§e" + text(row, "title", "任务") + " · " + localized(row));
                p.sendMessage("§7" + shortText(text(row, "nextAction", "")) + " §a" + text(row, "nextCommand", "/mycli journal"));
                if (TaskJournalModel.ready(row) && row.has("journalSubmitCommand")) p.sendMessage("§a验收并提交：" + row.get("journalSubmitCommand").getAsString());
            }
            if (out.has("nextCommand")) p.sendMessage("§a下一页：" + out.get("nextCommand").getAsString());
        } catch (IllegalArgumentException invalid) {
            plugin.communication().error(p, "INVALID_ARGUMENT", "请使用 mine|ready|available|history|story|all|guild|skills 与有效页码。", false, "/mycli journal mine");
        }
    }
    private static String summary(JsonObject page) {
        JsonObject counts = page.getAsJsonObject("counts");
        return "已接 " + counts.get("accepted") + " · 待交付 " + counts.get("ready_to_turn_in") + " · 待领奖 "
                + counts.get("ready_to_claim") + " · 可接 " + counts.get("available")
                + (counts.get("sourcesPending").getAsInt() > 0 ? " · 部分任务正在读取" : "");
    }
    private static String localized(JsonObject row) {
        return switch (text(row, "journalState", "reference")) {
            case "in_progress" -> "在办"; case "paused" -> "暂存"; case "ready_to_turn_in" -> "待交付";
            case "ready_to_claim" -> "待领奖"; case "completed" -> "已完成"; case "available" -> "可接取";
            case "expired" -> "已到期"; case "failed" -> "未通过"; case "cancelled" -> "已取消";
            case "blocked", "source_unavailable", "reward_uncertain" -> "待核对"; default -> "参考";
        };
    }
    private static String shortText(String text) { return text.length() > 180 ? text.substring(0, 180) + "…" : text; }
    private void submit(Player p, String id) {
        JsonObject row = rows(p, false).stream().filter(r -> TaskJournalModel.submitKey(r).equals(id)).findFirst().orElse(null);
        if (row == null || !row.has("submitCommand") || !TaskJournalModel.ready(row)
                || Boolean.TRUE.equals(DurableConfigStore.audit(plugin).get("commitUnknown"))) {
            plugin.communication().error(p, "TASK_NOT_SUBMITTABLE", "当前没有可提交的本人事项；先查询任务中心，不重放旧领取。", false, "/mycli journal");
            return;
        }
        String system = row.get("sourceSystem").getAsString();
        String source = row.get("sourceId").getAsString();
        switch (system) {
            case "assessment" -> {
                if (row.get("submitCommand").getAsString().equals("/mycli guild claim"))
                    plugin.guild().command(p, new String[]{"guild", "claim"});
                else plugin.skillAssessments().command(p, new String[]{"guild", "exam", "submit"});
            }
            case "contract" -> plugin.guild().command(p, new String[]{"guild", "claim"});
            case "commission" -> plugin.playerContracts().command(p, new String[]{"commission", "claim", source});
            case "site_reward" -> plugin.siteDungeons().command(p, new String[]{"dungeon", "claim", source});
            case "native_task" -> plugin.nativeRpg().delegate(p, "tasks", "claim", source);
            default -> throw new IllegalStateException("Unsupported server-owned journal action");
        }
        // Keep the original domain receipt authoritative: an async enqueue is not a completed goal.
        p.sendMessage("§7已按当前事项进入原生验收；是否交付以原回执为准。/mycli journal 复查，未知结果不要重复提交。");
    }
    private ItemStack icon(Material material, String title, String... lore) {
        ItemStack item = new ItemStack(material); var meta = item.getItemMeta();
        meta.setDisplayName(title); meta.setLore(List.of(lore)); item.setItemMeta(meta); return item;
    }
    private void menu(Player p, JsonObject out, String filter, int page) {
        Inventory inventory = Bukkit.createInventory(null, 27, "任务中心");
        List<String> ids = new ArrayList<>(); int slot = 0;
        for (JsonElement value : out.getAsJsonArray("items")) {
            JsonObject row = value.getAsJsonObject(); ids.add(TaskJournalModel.submitKey(row));
            boolean submit = TaskJournalModel.ready(row) && row.has("submitCommand");
            inventory.setItem(slot++, icon(submit ? Material.EMERALD : Material.BOOK,
                    text(row, "title", "任务"), localized(row), shortText(text(row, "nextAction", "")),
                    text(row, "nextCommand", "/mycli journal"), submit ? "点击进入原生验收" : "点击查看详情"));
        }
        if (page > 1) inventory.setItem(18, icon(Material.ARROW, "上一页"));
        inventory.setItem(19, icon(Material.WRITABLE_BOOK, "我的任务", summary(out)));
        inventory.setItem(20, icon(Material.EMERALD, "待交付和领奖"));
        inventory.setItem(21, icon(Material.COMPASS, "可接任务"));
        inventory.setItem(22, icon(Material.MAP, "主线冒险"));
        inventory.setItem(23, icon(Material.BOOK, "任务历史"));
        inventory.setItem(24, icon(Material.EXPERIENCE_BOTTLE, "技能进度"));
        if (page < out.get("pages").getAsInt()) inventory.setItem(26, icon(Material.ARROW, "下一页"));
        menus.put(inventory, new Menu(p.getUniqueId(), List.copyOf(ids), filter, page)); p.openInventory(inventory);
    }
    @EventHandler(priority = EventPriority.HIGHEST)
    public void click(InventoryClickEvent event) {
        Menu menu = menus.get(event.getView().getTopInventory()); if (menu == null) return;
        event.setCancelled(true);
        if (!(event.getWhoClicked() instanceof Player p) || !menu.owner().equals(p.getUniqueId())) return;
        int slot = event.getRawSlot(); if (slot < 0 || slot >= event.getView().getTopInventory().getSize() || event.getCurrentItem() == null) return;
        p.closeInventory();
        Bukkit.getScheduler().runTask(plugin, () -> {
            if (!p.isOnline()) return;
            if (slot < menu.ids().size()) {
                String id = menu.ids().get(slot);
                JsonObject row = rows(p).stream().filter(r -> TaskJournalModel.submitKey(r).equals(id)).findFirst().orElse(null);
                if (row != null && row.has("submitCommand") && TaskJournalModel.ready(row)) submit(p, id);
                else command(p, new String[]{"journal", menu.filter(), Integer.toString(menu.page())});
            } else if (slot == 22 && plugin.worldLife() != null && plugin.worldLife().story() != null) plugin.worldLife().story().openJournal(p);
            else if (slot >= 19 && slot <= 24) command(p, new String[]{"journal", "menu", List.of("mine", "ready", "available", "story", "history", "skills").get(slot - 19), "1"});
            else if (slot == 18 || slot == 26) command(p, new String[]{"journal", "menu", menu.filter(), Integer.toString(Math.max(1, menu.page() + (slot == 18 ? -1 : 1)))});
        });
    }
    @EventHandler(priority = EventPriority.HIGHEST)
    public void drag(InventoryDragEvent event) { if (menus.containsKey(event.getView().getTopInventory())) event.setCancelled(true); }
    @EventHandler public void close(InventoryCloseEvent event) { menus.remove(event.getInventory()); }
}
