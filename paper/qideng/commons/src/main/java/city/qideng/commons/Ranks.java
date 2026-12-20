package city.qideng.commons;

import city.qideng.session.Session;
import io.papermc.paper.event.player.PlayerTradeEvent;
import java.util.*;
import java.util.concurrent.CompletableFuture;
import net.luckperms.api.LuckPerms;
import net.luckperms.api.LuckPermsProvider;
import net.luckperms.api.model.group.Group;
import net.luckperms.api.node.types.InheritanceNode;
import net.luckperms.api.node.types.PermissionNode;
import org.bukkit.*;
import org.bukkit.entity.Player;
import org.bukkit.event.*;
import org.bukkit.persistence.PersistentDataType;

final class Ranks implements Listener {
    private static final String[] TITLES = {"旅人", "行旅", "乡贤"};
    private static final String[] GROUPS = {"default", "qd_traveller", "qd_citizen"};
    private static final int[] LIMIT = {3, 5, 8};
    private static final NamespacedKey CRAFT = new NamespacedKey("qidengfrontier","speciality");
    private final LuckPerms lp = LuckPermsProvider.get();
    private final NamespacedKey visits, trades;
    private final Commons plugin;
    private volatile boolean ready;

    Ranks(Commons plugin) {
        this.plugin = plugin;
        visits = new NamespacedKey(plugin, "visits");
        trades = new NamespacedKey(plugin, "trades");
        // Seed a new installation once. Never replace a subsequent operator edit.
        boolean seed = !plugin.getConfig().getBoolean("permissions-v1");
        boolean voice = !plugin.getConfig().getBoolean("voice-permissions-v1");
        var manager = lp.getGroupManager();
        CompletableFuture<Void> flow = CompletableFuture.completedFuture(null);
        for (int i=0; i<3; i++) {
            int tier=i;
            flow = flow.thenCompose(done -> manager.createAndLoadGroup(GROUPS[tier]))
                .thenCompose(g -> {
                    if (!seed && !(voice && tier == 0)) return CompletableFuture.completedFuture(null);
                    if (tier == 0) {
                        if (seed) base(g);
                        if (voice) {
                            // Access holds a per-player deny attachment until AuthMe verification.
                            allow(g, "voicechat.speak", true);
                            allow(g, "voicechat.listen", true);
                        }
                    }
                    else {
                        g.data().add(InheritanceNode.builder("default").build());
                        allow(g, "huskhomes.max_homes." + LIMIT[tier], true);
                    }
                    return manager.saveGroup(g);
                });
        }
        flow.whenComplete((done, problem) -> {
            if (problem != null) {
                plugin.getLogger().severe("LuckPerms group setup failed: " + problem.getClass().getSimpleName());
                return;
            }
            Bukkit.getScheduler().runTask(plugin, () -> {
                if (seed || voice) {
                    if (seed) plugin.getConfig().set("permissions-v1", true);
                    if (voice) plugin.getConfig().set("voice-permissions-v1", true);
                    plugin.saveConfig();
                }
                ready = true;
                plugin.getLogger().info("COMMONS groups ready default=3 qd_traveller=5 qd_citizen=8");
            });
        });
    }

    boolean ready() { return ready; }

    private static void allow(Group group, String node, boolean value) {
        if (group.getNodes().stream().noneMatch(n -> n.getKey().equals(node)))
            group.data().add(PermissionNode.builder(node).value(value).build());
    }

    private static void base(Group group) {
        for (String node : List.of("minecraft.command.msg", "minecraft.command.tell", "minecraft.command.w",
                "qideng.chat.local", "qideng.chat.shout", "qideng.pack.use", "qideng.travel",
                "qideng.residents.talk", "qideng.voice.use", "gsit.sit", "gsit.sit.click",
                "gsit.lay", "gsit.crawl", "gsit.spin", "gsit.bellyflop")) allow(group, node, true);
        for (String cmd : List.of("home","homelist","sethome","delhome","tpa","tpahere",
                "tpaccept","tpdeny","tpdecline","tpignore")) allow(group, "huskhomes.command."+cmd, true);
        for (String cmd : List.of("tp","tphere","tpoffline","tpaall","tpauto","rtp","back","phome","phomelist",
                "spawn.other","home.other","homelist.other","delhome.other","edithome.other","edithome.privacy",
                "setspawn","setwarp","huskhomes.reload")) allow(group, "huskhomes.command."+cmd, false);
        for (String node : List.of("minecraft.command.teleport","minecraft.command.tp","minecraft.command.op",
                "minecraft.command.give","minecraft.command.gamemode","minecraft.admin.command_feedback",
                "bukkit.broadcast.admin","bukkit.command.plugins","gsit.playersit","qideng.admin",
                "qideng.residents.admin","qideng.frontier.inspect","qideng.frontier.build",
                "qideng.voice.codec","qideng.commons.admin","luckperms.*")) allow(group, node, false);
    }

    private static int bits(Player p, NamespacedKey key) {
        return p.getPersistentDataContainer().getOrDefault(key, PersistentDataType.INTEGER, 0) & 7;
    }
    private static void mark(Player p, NamespacedKey key, int index) {
        int before = bits(p,key), after = before | (1 << index);
        if (before != after) p.getPersistentDataContainer().set(key, PersistentDataType.INTEGER, after);
    }

    @EventHandler(priority=EventPriority.MONITOR, ignoreCancelled=true)
    public void trade(PlayerTradeEvent event) {
        Player p=event.getPlayer();
        if (!Session.ready(p) || p.getWorld()!=plugin.world) return;
        String code = event.getTrade().getResult().getPersistentDataContainer().get(CRAFT, PersistentDataType.STRING);
        if (code==null || !code.matches("[0-2]/[0-4]") ||
            !event.getMerchant().getScoreboardTags().contains("qd_worker_"+code.replace('/','_'))) return;
        int i=code.charAt(0)-'0';
        if (Commons.inTown(p, i)) {
            mark(p, visits, i);
            mark(p, trades, i);
        }
    }

    private static int effective(Player p) {
        return p.hasPermission("group."+GROUPS[2]) ? 2 : p.hasPermission("group."+GROUPS[1]) ? 1 : 0;
    }
    void scan(Player p) {
        if (p.getWorld() == plugin.world)
            for (int i=0;i<3;i++) if (Commons.inTown(p,i)) mark(p,visits,i);
        int target = bits(p,trades)==7 ? 2 : bits(p,visits)==7 ? 1 : 0;
        if (!ready || target<=effective(p)) return;
        var u=lp.getUserManager().getUser(p.getUniqueId());
        if (u==null) return;
        var node=InheritanceNode.builder(GROUPS[target]).build();
        if (!u.data().add(node).wasSuccessful()) return;
        if (target==2) u.data().remove(InheritanceNode.builder(GROUPS[1]).build());
        lp.getUserManager().saveUser(u).exceptionally(error -> {
            plugin.getLogger().severe("Rank save failed. Reconcile on next join.");
            return null;
        });
        p.sendMessage("灯河见闻 · 晋升"+TITLES[target]+"，可设置 "+LIMIT[target]+" 个家。");
    }

    void show(Player p) {
        int tier=effective(p);
        p.sendMessage("灯河身份 · "+TITLES[tier]+" · 家 "+LIMIT[tier]+" 处 · 大背包 54 格");
        p.sendMessage("三镇足迹 "+Integer.bitCount(bits(p,visits))+"/3 → 行旅 5 家　特产交易 "+
            Integer.bitCount(bits(p,trades))+"/3 → 乡贤 8 家");
        for(int i=0;i<3;i++) p.sendMessage(Commons.TOWNS[i]+
            ((bits(p,visits)&1<<i)!=0 ? "　已到访" : "　待到访")+
            ((bits(p,trades)&1<<i)!=0 ? "　已购特产" : "　待购特产"));
    }
}
