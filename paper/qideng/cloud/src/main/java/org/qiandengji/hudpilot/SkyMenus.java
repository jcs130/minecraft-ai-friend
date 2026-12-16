package org.qiandengji.hudpilot;

import city.qideng.session.Session;
import java.util.*;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.*;
import org.bukkit.entity.Player;
import org.bukkit.event.*;
import org.bukkit.event.inventory.*;
import org.bukkit.inventory.*;
import org.bukkit.persistence.PersistentDataType;

/** Vanilla client menus. Nothing displayed here is a transferable survival item. */
final class SkyMenus implements Listener {
    private final SkyCity plugin;
    private final World sky;
    private final HubStore db;
    private final ContentRegistry catalog;
    private final SkyCourt court;
    private final SkyLandmarks sites;
    private static final NamespacedKey BLADE=new NamespacedKey("qideng","sky_edge_until");
    private static final String[] BUFFS={"MINE","FISH","FEATHER","BLADE"};
    private static final String[] STARS={"星矿赐福","溪风赐福","轻羽赐福","锋芒赐福"};
    private static final String[] EFFECTS={"首次锻造时职业经验翻倍","茶馆分享多得 5 羁绊","完成跃空委托增加 1 点草木经验","擂台伤害 +1"};
    private static final Material[] ICONS={Material.DIAMOND_PICKAXE,Material.FISHING_ROD,Material.FEATHER,Material.IRON_SWORD};
    private static final String[] TYPES={"weapon","armor","rune"};

    SkyMenus(SkyCity plugin,World sky,HubStore db,ContentRegistry catalog,SkyCourt court,SkyLandmarks sites) {
        this.plugin=plugin; this.sky=sky; this.db=db; this.catalog=catalog; this.court=court; this.sites=sites;
    }

    /** Model only. Paper carries no armor, attack, food or tool components. */
    static ItemStack icon(Material model,String name,NamedTextColor color,String... lines) {
        ItemStack item=ItemStack.of(Material.PAPER);
        item.editMeta(meta->{
            meta.setItemModel(model.getKey());
            meta.displayName(Component.text(name,NamedTextColor.GOLD));
            meta.lore(Arrays.stream(lines).map(line->Component.text(line,color)).toList());
        });
        return item;
    }

    static abstract class FixedMenu implements InventoryHolder {
        private boolean refreshPending;

        final boolean select(SkyCity plugin,InventoryClickEvent e) {
            if(!e.isCancelled() && e.getClick()==ClickType.LEFT && e.getAction()==InventoryAction.PICKUP_ALL
                    && e.getRawSlot()>=0 && e.getRawSlot()<getInventory().getSize()) {
                e.setCancelled(true);
                return true;
            }
            block(plugin,e);
            return false;
        }

        // Client drag and hotbar predictions can outlive the cancelled event.
        // Resend the authoritative contents after this tick, only for this view.
        final void block(SkyCity plugin,InventoryInteractEvent e) {
            e.setCancelled(true);
            if(refreshPending || !(e.getWhoClicked() instanceof Player p)) return;
            refreshPending=true;
            Bukkit.getScheduler().runTask(plugin,()->{
                refreshPending=false;
                if(p.isOnline() && p.getOpenInventory().getTopInventory().getHolder()==this) p.updateInventory();
            });
        }
    }

    private static final class Page extends FixedMenu {
        final UUID owner;
        final Inventory inv;
        final Map<Integer,Runnable> clicks=new HashMap<>();
        Page(Player p,int rows,String title) {
            owner=p.getUniqueId();
            inv=Bukkit.createInventory(this,rows*9,Component.text(title,NamedTextColor.DARK_AQUA));
        }
        @Override public Inventory getInventory() { return inv; }
        void add(int slot,Material icon,String name,String detail,Runnable click) {
            inv.setItem(slot,SkyMenus.icon(icon,name,NamedTextColor.AQUA,detail));
            clicks.put(slot,click);
        }
    }

    @EventHandler public void drag(InventoryDragEvent e) {
        if(e.getView().getTopInventory().getHolder() instanceof Page page) page.block(plugin,e);
    }
    @EventHandler public void click(InventoryClickEvent e) {
        if(!(e.getView().getTopInventory().getHolder() instanceof Page page)) return;
        if(!page.select(plugin,e) || !(e.getWhoClicked() instanceof Player p) || !page.owner.equals(p.getUniqueId())) return;
        Runnable click=page.clicks.get(e.getRawSlot());
        if(click==null) return;
        page.clicks.clear();
        Bukkit.getScheduler().runTask(plugin,()->{
            if(!Session.ready(p) || p.isDead() || p.getWorld()!=sky || p.getOpenInventory().getTopInventory().getHolder()!=page) return;
            p.closeInventory();
            db.loadOrCreate(p.getUniqueId(),p.getName());
            click.run();
        });
    }

    private void show(Player p,Page page) {
        page.add(page.inv.getSize()-1,Material.RECOVERY_COMPASS,"星光罗盘","返回地标目录",()->open(p,"warp"));
        p.openInventory(page.inv);
    }

    void open(Player p,String action) {
        if(!Session.ready(p) || p.getWorld()!=sky || p.isDead()) return;
        var profile=db.loadOrCreate(p.getUniqueId(),p.getName());
        switch(action) {
            case "commissions" -> board(p);
            case "forge" -> forge(p,profile);
            case "arena" -> court.open(p);
            case "tea" -> tea(p,profile);
            case "stargaze" -> stars(p);
            case "status","profile" -> profile(p,profile);
            default -> compass(p);
        }
    }

    private void compass(Player p) {
        var page=new Page(p,3,"浮空岛 · 星光罗盘");
        page.add(10,Material.BEACON,"中心星泉广场","/sky plaza",()->p.performCommand("sky plaza"));
        page.add(11,Material.LANTERN,"南引桥 · 林汐","接引与岛上指引",()->sites.warp(p,"npc_linxi"));
        page.add(12,Material.ANVIL,"巴顿工坊","擂台专用装备与符文",()->sites.warp(p,"npc_barton"));
        page.add(13,Material.HONEY_BOTTLE,"苏璃茶馆","与纱织分享茶点",()->sites.warp(p,"npc_suli"));
        page.add(14,Material.WRITABLE_BOOK,"米娅公会","每日三选二委托",()->sites.warp(p,"npc_mia"));
        page.add(15,Material.SHIELD,"东斗技场 · 艾伦","挑战四守卫",()->sites.warp(p,"npc_allen"));
        page.add(16,Material.NETHER_STAR,"西南观瀑亭","观星祈愿",()->sites.warp(p,"stargaze_altar"));
        page.add(20,Material.BOOK,"薇拉档案馆","查看伙伴与职业进度",()->sites.warp(p,"npc_vera"));
        page.add(21,Material.AMETHYST_SHARD,"西北星环圣塔","外景可游览，塔内试炼尚未开放",()->sites.warp(p,"nw_spire_seal"));
        page.add(22,Material.WRITABLE_BOOK,"和身边的人聊聊","面对角色潜行右键，或用 /sky talk",()->p.performCommand("sky talk"));
        page.add(23,Material.OAK_DOOR,"离岛返程","/sky back",()->p.performCommand("sky back"));
        page.add(24,Material.MAP,"查看今日委托","/sky commissions",()->board(p));
        if(plugin.pack.active(p)) {
            Map.of(10,"plaza_halo",13,"tea_bloom",20,"sky_seal").forEach((slot,key)->{
                var icon=Objects.requireNonNull(page.inv.getItem(slot));
                icon.editMeta(meta->meta.setItemModel(new NamespacedKey("qideng_sky",key)));
                page.inv.setItem(slot,icon);
            });
            page.add(18,Material.FIREWORK_STAR,"预览浮岛特效","仅自己可见 · /sky pack preview",()->plugin.pack.command(p,"preview"));
            page.add(26,Material.BARRIER,"关闭浮岛资源包","回到原版图标 · /sky pack off",()->plugin.pack.command(p,"off"));
        } else {
            page.add(18,Material.FIREWORK_STAR,"可选浮岛资源包","从 GitHub 下载 · 233 KiB · /sky pack",()->plugin.pack.command(p,""));
        }
        p.openInventory(page.inv);
    }

    private void board(Player p) {
        UUID id=p.getUniqueId();
        var page=new Page(p,3,"米娅 · 今日委托  "+db.getClaimedCount(id)+"/2");
        for(var q:db.getCommissions(id)) {
            String hint=switch(q.templateId()) {
                case "m1_arena_dummy" -> "擂台累计伤害 /sky arena";
                case "m1_stargaze" -> "观星 /sky stargaze";
                case "m1_skydive" -> "从浮岛边缘跃入云海";
                default -> "分享茶点 /sky tea";
            };
            page.add(11+q.slot()*2,q.claimed()?Material.EMERALD:Material.PAPER,
                    q.title()+" "+q.progress()+"/"+q.targetCount(),q.claimed()?"已领取":
                    q.isCompleted()?"领取 "+q.rewardCoins()+" 灯币和 "+q.rewardTokens()+" 星徽":hint,()->{
                String answer=switch(db.claimCommission(id,q.slot())) {
                    case CLAIMED -> "已结算委托，奖励存入浮岛账本。";
                    case ALREADY_CLAIMED -> "这张委托已领取。";
                    case NOT_READY -> hint;
                    case DAILY_CAP_REACHED -> "今日已领取两份委托奖励。";
                };
                p.sendMessage(answer);
            });
        }
        show(p,page);
    }

    private void profile(Player p,HubStore.PlayerProfile s) {
        var comp=db.getCompanion(s.uuid());
        p.sendMessage("浮岛档案 · 灯币 "+s.coins()+" · 星徽 "+s.tokens()+" · 今日委托 "+db.getClaimedCount(s.uuid())+"/2");
        p.sendMessage(comp.maidName()+" · 羁绊 Lv."+comp.bondLevel()+" ("+comp.bondXp()+") · 擂台积分 "+comp.elo());
        p.sendMessage("擂台伤害加成 +"+bonus(p)+"　"+String.join(" / ",Arrays.stream(TYPES).map(t->
                p.getPersistentDataContainer().getOrDefault(key(t),PersistentDataType.STRING,"未装配")).toList()));
        var names=Map.of("mining","采矿","botany","草木","smithing_alchemy","锻造","enchanting_runes","符文","tea_bakery","茶饮");
        p.sendMessage(String.join("　",db.getProfessions(s.uuid()).stream().map(f->
                names.get(f.professionId())+" Lv."+f.level()+" ("+f.exp()+")").toList()));
        for(int i=0;i<BUFFS.length;i++) if(active(s,BUFFS[i]))
            p.sendMessage(STARS[i]+" · 剩余 "+(1+(s.blessingExpiresAtMs()-System.currentTimeMillis())/60000)+" 分钟");
    }

    static boolean active(HubStore.PlayerProfile profile,String code) {
        return code.equals(profile.blessing()) && profile.blessingExpiresAtMs()>System.currentTimeMillis();
    }

    private void stars(Player p) {
        var page=new Page(p,3,"观瀑亭 · 星运祈愿");
        for(int i=0;i<4;i++) {
            int n=i;
            page.add(10+i*2,ICONS[i],STARS[i],EFFECTS[i]+" · 30 分钟，覆盖前一项",()->{
                var s=db.setBlessing(p.getUniqueId(),BUFFS[n],1800000L);
                p.getPersistentDataContainer().set(BLADE,PersistentDataType.LONG,n==3?s.blessingExpiresAtMs():0L);
                db.recordCommissionProgress(p.getUniqueId(),"m1_stargaze",1);
                p.sendMessage(STARS[n]+" · 赐福已生效，持续 30 分钟。");
                p.spawnParticle(Particle.END_ROD,p.getLocation().add(0,1,0),25,.5,.6,.5,.025);
                plugin.pack.flash(p,p.getLocation().add(0,.15,0),"sr_halo");
            });
        }
        show(p,page);
    }

    private void tea(Player p,HubStore.PlayerProfile s) {
        var page=new Page(p,3,"苏璃茶馆 · "+s.coins()+" 灯币");
        int slot=10;
        for(var tea:catalog.consumables().values()) {
            if(tea.bondGain()<=0) continue;
            int price=Math.max(5,tea.recipeCoins());
            page.add(slot++,Material.valueOf(tea.bukkitMaterial()),tea.name(),price+" 灯币 · 分享给纱织，羁绊 +"+tea.bondGain(),()->{
                var now=db.getProfile(s.uuid());
                if(now.dailyFeedCount()>=HubStore.MAX_DAILY_FEED || now.dailyBondGained()>=HubStore.MAX_DAILY_BOND) {
                    p.sendMessage("今天的分享或羁绊已达上限，请明天再来。"); return;
                }
                if(db.applyCurrencyDeltaAtomic(s.uuid(),-price,0,"tea:"+tea.id(),null)
                        !=HubStore.CurrencyTxStatus.SUCCESS) {
                    p.sendMessage("灯币不足，去米娅那里看看今日委托。"); return;
                }
                db.recordFeedBond(s.uuid(),tea.bondGain()+(active(now,"FISH")?5:0));
                db.addProfessionExp(s.uuid(),"tea_bakery",5);
                db.recordCommissionProgress(s.uuid(),"m1_tea_bond",1);
                p.sendMessage("分享了"+tea.name()+"，纱织的羁绊提升了。");
                p.spawnParticle(Particle.HEART,p.getLocation().add(0,1.7,0),6,.3,.2,.3,0);
                plugin.pack.flash(p,p.getLocation().add(0,.2,0),"sr_bloom");
            });
        }
        show(p,page);
    }

    private static NamespacedKey key(String field) { return new NamespacedKey("qideng","sky_"+field); }

    static int bonus(Player p) {
        var data=p.getPersistentDataContainer();
        int damage=data.getOrDefault(BLADE,PersistentDataType.LONG,0L)>System.currentTimeMillis()?1:0;
        for(String type:TYPES) damage+=data.getOrDefault(key(type+"_power"),PersistentDataType.INTEGER,0);
        return Math.min(damage,5);
    }

    private void forge(Player p,HubStore.PlayerProfile s) {
        var page=new Page(p,6,"巴顿 · 擂台工坊 · "+s.coins()+" 灯币");
        int slot=0;
        for(var w:catalog.weapons().values()) option(p,page,slot++,"weapon",Material.IRON_SWORD,
                w.id(),w.name(),w.recipeCoins(),(w.tier()+1)/2);
        slot=18;
        for(var a:catalog.armors().values()) option(p,page,slot++,"armor",Material.IRON_CHESTPLATE,
                a.id(),a.name(),a.recipeCoins(),(a.tier()+1)/2);
        slot=36;
        for(var r:catalog.runes().values()) option(p,page,slot++,"rune",Material.AMETHYST_SHARD,
                r.id(),r.name(),r.recipeCoins(),1);
        page.add(49,Material.BOOK,"仅限云城擂台","各类装备选一件，含赐福最多 +5，不进生存背包",()->open(p,"profile"));
        show(p,page);
    }

    private void option(Player p,Page page,int slot,String type,Material icon,String id,String name,int price,int power) {
        page.add(slot,icon,name,"首次 "+price+" 灯币，已解锁免费换装 · 擂台伤害 +"+power,()->{
            var uuid=p.getUniqueId();
            var result=db.applyCurrencyDeltaAtomic(uuid,-price,0,"forge:"+id,"forge:"+uuid+":"+id);
            if(result==HubStore.CurrencyTxStatus.INSUFFICIENT_FUNDS) {
                p.sendMessage("灯币不足，去米娅那里看看今日委托。"); return;
            }
            if(result==HubStore.CurrencyTxStatus.SUCCESS)
                db.addProfessionExp(uuid,type.equals("rune")?"enchanting_runes":"smithing_alchemy",
                        active(db.getProfile(uuid),"MINE")?20:10);
            var data=p.getPersistentDataContainer();
            data.set(key(type),PersistentDataType.STRING,name);
            data.set(key(type+"_power"),PersistentDataType.INTEGER,power);
            p.sendMessage("擂台已装配「"+name+"」，总伤害加成 +"+bonus(p)+"。");
        });
    }
}
