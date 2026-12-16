package org.qiandengji.hudpilot;

import city.qideng.session.Session;
import io.papermc.paper.datacomponent.DataComponentTypes;
import io.papermc.paper.datacomponent.item.TooltipDisplay;
import io.papermc.paper.dialog.Dialog;
import io.papermc.paper.registry.data.dialog.ActionButton;
import io.papermc.paper.registry.data.dialog.DialogBase;
import io.papermc.paper.registry.data.dialog.action.DialogAction;
import io.papermc.paper.registry.data.dialog.body.DialogBody;
import io.papermc.paper.registry.data.dialog.type.DialogType;
import java.time.Duration;
import java.util.*;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickCallback;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.*;
import org.bukkit.entity.Player;
import org.bukkit.event.*;
import org.bukkit.event.inventory.*;
import org.bukkit.event.player.*;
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
    private final SkyGear gear;
    private final Map<UUID,UUID> dialogTokens=new HashMap<>();
    static final NamespacedKey KEY_WEAPON_ID=new NamespacedKey("qideng","sky_weapon_id");
    static final NamespacedKey KEY_ARMOR_ID=new NamespacedKey("qideng","sky_armor_id");
    static final NamespacedKey KEY_RUNE_ID=new NamespacedKey("qideng","sky_rune_id");
    private static final NamespacedKey KEY_WEAPON_LEGACY=new NamespacedKey("qideng","sky_weapon");
    private static final NamespacedKey KEY_ARMOR_LEGACY=new NamespacedKey("qideng","sky_armor");
    private static final NamespacedKey KEY_RUNE_LEGACY=new NamespacedKey("qideng","sky_rune");
    private static final NamespacedKey KEY_UNLOCKED=new NamespacedKey("qideng","sky_unlocked");
    private static final NamespacedKey BLADE=new NamespacedKey("qideng","sky_edge_until");
    private static final TooltipDisplay HIDE_ATTRS=TooltipDisplay.tooltipDisplay()
            .addHiddenComponents(DataComponentTypes.ATTRIBUTE_MODIFIERS).build();
    private static final String[] BUFFS={"MINE","FISH","FEATHER","BLADE"};
    private static final String[] STARS={"星矿赐福","溪风赐福","轻羽赐福","锋芒赐福"};
    private static final String[] EFFECTS={"首次锻造时职业经验翻倍","茶馆分享多得 5 羁绊","完成跃空委托增加 1 点草木经验","擂台攻击与法强 +3"};
    private static final Material[] ICONS={Material.DIAMOND_PICKAXE,Material.FISHING_ROD,Material.FEATHER,Material.IRON_SWORD};

    record ArenaStats(
            ContentRegistry.WeaponSpec weapon,
            ContentRegistry.ArmorSetSpec armor,
            ContentRegistry.RuneSpec rune,
            int maxHp,
            int atk,
            int sp,
            int arm,
            int critPct,
            int spdPct
    ) {
        int primaryOffense() {
            return "STAFF".equals(weapon.archetype()) ? sp : atk;
        }
        int offenseBonus() {
            return Math.max(0, primaryOffense() - 6);
        }
        String shortSummary() {
            return "HP " + maxHp + " · ATK " + atk + " · SP " + sp
                    + " · ARM " + arm + " · 暴击 " + critPct + "%"
                    + (spdPct > 0 ? " · 移速 +" + spdPct + "%" : "");
        }
    }

    SkyMenus(SkyCity plugin,World sky,HubStore db,ContentRegistry catalog,SkyCourt court,SkyLandmarks sites,SkyGear gear) {
        this.plugin=plugin; this.sky=sky; this.db=db; this.catalog=catalog; this.court=court; this.sites=sites; this.gear=gear;
    }

    static final class Page implements InventoryHolder {
        final UUID owner;
        final Inventory inv;
        final Map<Integer,Runnable> clicks=new HashMap<>();
        Page(Player p,int rows,String title) {
            owner=p.getUniqueId();
            inv=Bukkit.createInventory(this,rows*9,Component.text(title,NamedTextColor.DARK_AQUA));
        }
        @Override public Inventory getInventory() { return inv; }
        void add(int slot,Material icon,String name,String detail,Runnable click) {
            ItemStack item=new ItemStack(icon);
            item.editMeta(meta->{
                meta.displayName(Component.text(name,NamedTextColor.GOLD));
                meta.lore(List.of(Component.text(detail,NamedTextColor.AQUA)));
            });
            add(slot,item,click);
        }
        void add(int slot,ItemStack item,Runnable click) {
            inv.setItem(slot,item);
            clicks.put(slot,click);
        }
    }

    @EventHandler public void drag(InventoryDragEvent e) {
        if(e.getView().getTopInventory().getHolder() instanceof Page) e.setCancelled(true);
    }
    @EventHandler public void click(InventoryClickEvent e) {
        if(!(e.getView().getTopInventory().getHolder() instanceof Page page)) return;
        e.setCancelled(true);
        if(!(e.getWhoClicked() instanceof Player p) || !page.owner.equals(p.getUniqueId()) || !e.isLeftClick()) return;
        Runnable click=page.clicks.get(e.getRawSlot());
        if(click==null) return;
        page.clicks.clear();
        Bukkit.getScheduler().runTask(plugin,()->{
            if(!Session.ready(p) || p.getWorld()!=sky || plugin.returning(p) || p.getOpenInventory().getTopInventory().getHolder()!=page) return;
            p.closeInventory();
            db.loadOrCreate(p.getUniqueId(),p.getName());
            click.run();
        });
    }

    private void show(Player p,Page page) {
        page.add(page.inv.getSize()-1,Material.RECOVERY_COMPASS,"星光罗盘","返回地标目录",()->open(p,"warp"));
        p.openInventory(page.inv);
    }

    void clearDialog(Player p) { dialogTokens.remove(p.getUniqueId()); }
    @EventHandler public void quit(PlayerQuitEvent e) { dialogTokens.remove(e.getPlayer().getUniqueId()); }
    @EventHandler public void world(PlayerChangedWorldEvent e) {
        if (e.getFrom() == sky) dialogTokens.remove(e.getPlayer().getUniqueId());
    }

    void open(Player p,String action) {
        if(!Session.ready(p) || p.getWorld()!=sky || p.isDead() || plugin.returning(p)) return;
        var profile=db.loadOrCreate(p.getUniqueId(),p.getName());
        switch(action) {
            case "commissions" -> board(p,profile);
            case "forge" -> forge(p,profile);
            case "forge_dialog" -> openForgeDialog(p,profile);
            case "arena" -> court.open(p);
            case "court" -> court.openDialog(p);
            case "dummy" -> court.startDummy(p,false);
            case "glide" -> gear.toggleGlide(p);
            case "tea" -> tea(p,profile);
            case "stargaze" -> stars(p);
            case "status","profile" -> profile(p,profile);
            default -> compass(p);
        }
    }

    private boolean hasClaimableCommission(UUID id) {
        return db.getClaimedCount(id)<2 && db.getCommissions(id).stream().anyMatch(q->!q.claimed() && q.isCompleted());
    }

    private void compass(Player p) {
        var page=new Page(p,3,"浮空岛 · 星光罗盘");
        boolean hasClaim=hasClaimableCommission(p.getUniqueId());
        page.add(10,Material.BEACON,"中心星泉广场","/sky plaza",()->p.performCommand("sky plaza"));
        page.add(11,Material.LANTERN,"南引桥 · 林汐","接引与岛上指引",()->sites.warp(p,"npc_linxi"));
        page.add(12,Material.ANVIL,"巴顿工坊","擂台专用装备与符文",()->sites.warp(p,"npc_barton"));
        page.add(13,Material.HONEY_BOTTLE,"苏璃茶馆","与纱织分享茶点",()->sites.warp(p,"npc_suli"));
        page.add(14,Material.WRITABLE_BOOK,"米娅 · 星泉委托所",hasClaim?"★ 有可领取委托报酬！（每日三选二）":"每日三选二委托",()->sites.warp(p,"npc_mia"));
        page.add(15,Material.SHIELD,"东斗技场 · 艾伦","挑战四守卫",()->sites.warp(p,"npc_allen"));
        page.add(16,Material.NETHER_STAR,"西南观瀑亭","观星祈愿",()->sites.warp(p,"stargaze_altar"));
        page.add(20,Material.BOOK,"薇拉档案馆","查看伙伴与职业进度",()->sites.warp(p,"npc_vera"));
        page.add(21,Material.AMETHYST_SHARD,"西北星环圣塔","外景可游览，塔内试炼尚未开放",()->sites.warp(p,"nw_spire_seal"));
        page.add(22,Material.WRITABLE_BOOK,"和身边的人聊聊","面对角色潜行右键，或用 /sky talk",()->p.performCommand("sky talk"));
        page.add(23,Material.OAK_DOOR,"离岛返程","/sky back",()->p.performCommand("sky back"));
        page.add(24,Material.MAP,"查看今日委托",hasClaim?"★ 有已完成委托可领奖 · /sky commissions":"/sky commissions",()->open(p,"commissions"));
        if(hasClaim) {
            for(int slot:new int[]{14,24}) {
                var item=page.inv.getItem(slot);
                if(item!=null) {
                    item.setData(DataComponentTypes.ENCHANTMENT_GLINT_OVERRIDE,true);
                    page.inv.setItem(slot,item);
                }
            }
        }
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
        page.add(19,Material.ARMOR_STAND,"测伤木桩 · 试招","进入东斗技场测试四系连招与 DPS · /sky dummy",()->open(p,"dummy"));
        page.add(25,Material.FEATHER,"轻羽星翼 · 滑翔","需激活轻羽赐福 · /sky glide",()->open(p,"glide"));
        p.openInventory(page.inv);
    }

    private void board(Player p,HubStore.PlayerProfile prof) {
        UUID id=p.getUniqueId();
        var page=new Page(p,3,"米娅 · 今日委托  "+db.getClaimedCount(id)+"/2");
        for(var q:db.getCommissions(id)) {
            String hint=switch(q.templateId()) {
                case "m1_arena_dummy" -> "擂台切磋或木桩测伤 /sky dummy";
                case "m1_stargaze" -> "观星 /sky stargaze";
                case "m1_skydive" -> "从浮岛边缘跃入云海";
                default -> "分享茶点 /sky tea";
            };
            ItemStack item=new ItemStack(q.claimed()?Material.EMERALD:q.isCompleted()?Material.ENCHANTED_BOOK:Material.PAPER);
            item.editMeta(meta->{
                meta.displayName(Component.text(q.title()+" "+q.progress()+"/"+q.targetCount(),
                        q.claimed()?NamedTextColor.GRAY:q.isCompleted()?NamedTextColor.GREEN:NamedTextColor.GOLD));
                meta.lore(List.of(Component.text(q.claimed()?"已领取":
                        q.isCompleted()?"领取 "+q.rewardCoins()+" 灯币和 "+q.rewardTokens()+" 星徽":hint,NamedTextColor.AQUA)));
            });
            if(!q.claimed() && q.isCompleted()) item.setData(DataComponentTypes.ENCHANTMENT_GLINT_OVERRIDE,true);
            page.add(11+q.slot()*2,item,()->{
                var status=db.claimCommission(id,q.slot());
                if(status==HubStore.ClaimStatus.CLAIMED) p.playSound(p,Sound.ENTITY_PLAYER_LEVELUP,0.55f,1.35f);
                String answer=switch(status) {
                    case CLAIMED -> "已结算委托，奖励存入浮岛账本。";
                    case ALREADY_CLAIMED -> "这张委托已领取。";
                    case NOT_READY -> hint;
                    case DAILY_CAP_REACHED -> "今日已领取两份委托奖励。";
                };
                p.sendMessage(answer);
            });
        }
        page.add(22,Material.SUNFLOWER,"委托账本进度 · "+db.getClaimedCount(id)+"/2",
                "灯币 "+prof.coins()+" · 星徽 "+prof.tokens()+" · 点亮附魔书即可领奖",()->open(p,"profile"));
        show(p,page);
    }

    private void profile(Player p,HubStore.PlayerProfile s) {
        var comp=db.getCompanion(s.uuid());
        ArenaStats live=stats(p);
        String armorName=live.armor()!=null?live.armor().name():"未装配（见习轻甲）";
        String runeName=live.rune()!=null?live.rune().name():"未装配";
        String gearSummary="["+live.weapon().archetype()+"] "+live.weapon().name()+" / "+armorName+" / "+runeName;
        var names=Map.of("mining","采矿","botany","草木","smithing_alchemy","锻造","enchanting_runes","符文","tea_bakery","茶饮");
        String profSummary=String.join("　",db.getProfessions(s.uuid()).stream().map(f->
                names.get(f.professionId())+" Lv."+f.level()+" ("+f.exp()+")").toList());
        p.sendMessage("浮岛档案 · 灯币 "+s.coins()+" · 星徽 "+s.tokens()+" · 今日委托 "+db.getClaimedCount(s.uuid())+"/2");
        p.sendMessage(comp.maidName()+" · 羁绊 Lv."+comp.bondLevel()+" ("+comp.bondXp()+") · 擂台积分 "+comp.elo());
        p.sendMessage("擂台面板 "+live.shortSummary()+"　"+gearSummary);
        p.sendMessage(profSummary);
        String blessingText="无生效星运赐福";
        for(int i=0;i<BUFFS.length;i++) if(active(s,BUFFS[i])) {
            long mins=1+(s.blessingExpiresAtMs()-System.currentTimeMillis())/60000;
            blessingText=STARS[i]+"（剩余 "+mins+" 分钟）";
            p.sendMessage(STARS[i]+" · 剩余 "+mins+" 分钟");
        }
        UUID id=p.getUniqueId();
        UUID token=UUID.randomUUID();
        dialogTokens.put(id,token);
        String body="灯币 "+s.coins()+"  |  星徽 "+s.tokens()+"  |  今日委托 "+db.getClaimedCount(id)+"/2"
                +"\n云城茶伴："+comp.maidName()+" · 羁绊 Lv."+comp.bondLevel()+" ("+comp.bondXp()+")  |  擂台积分 "+comp.elo()
                +"\n面板："+live.shortSummary()
                +"\n配装："+gearSummary
                +"\n赐福："+blessingText
                +"\n生活职业："+profSummary;
        List<ActionButton> buttons=List.of(
                forgeDialogButton(id,token,"流派换装",()->open(p,"forge_dialog")),
                forgeDialogButton(id,token,"星运祈愿",()->open(p,"stargaze")),
                forgeDialogButton(id,token,"今日委托",()->open(p,"commissions")),
                forgeDialogButton(id,token,"轻羽星翼",()->gear.toggleGlide(p)),
                forgeDialogButton(id,token,"关闭",()->{}));
        p.showDialog(Dialog.create(factory->factory.empty()
                .base(DialogBase.builder(Component.text("浮空岛档案 · 人物与伙伴面板",NamedTextColor.AQUA))
                        .pause(false).canCloseWithEscape(true)
                        .body(List.of(
                                DialogBody.item(ItemStack.of(Material.ENCHANTED_BOOK),null,false,false,24,24),
                                DialogBody.plainMessage(Component.text(body),300)))
                        .build())
                .type(DialogType.multiAction(buttons,null,2))));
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
                if(n!=2) gear.stopGlide(p);
                db.recordCommissionProgress(p.getUniqueId(),"m1_stargaze",1);
                p.playSound(p,Sound.BLOCK_AMETHYST_BLOCK_CHIME,0.7f,1.2f);
                p.sendMessage(STARS[n]+" · 赐福已生效，持续 30 分钟。");
                p.spawnParticle(Particle.END_ROD,p.getLocation().add(0,1,0),25,.5,.6,.5,.025);
                plugin.pack.flash(p,p.getLocation().add(0,.15,0),"sr_halo");
            });
        }
        page.add(22,Material.FEATHER,"轻羽星翼 · 原生滑翔","需先激活「轻羽赐福」，无鞘翅短程滑翔",()->gear.toggleGlide(p));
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
                p.playSound(p,Sound.ENTITY_EXPERIENCE_ORB_PICKUP,0.55f,1.25f);
                p.sendMessage("分享了"+tea.name()+"，纱织的羁绊提升了。");
                p.spawnParticle(Particle.HEART,p.getLocation().add(0,1.7,0),6,.3,.2,.3,0);
                plugin.pack.flash(p,p.getLocation().add(0,.2,0),"sr_bloom");
            });
        }
        page.add(22,Material.HONEY_BOTTLE,"品尝云雾试饮茶","岛内限定 · 原生 26.3 饮用动画体验",()->gear.startTeaTaste(p,"云雾红茶"));
        show(p,page);
    }

    private static NamespacedKey idKey(String type) {
        return switch(type) {
            case "weapon" -> KEY_WEAPON_ID;
            case "armor" -> KEY_ARMOR_ID;
            default -> KEY_RUNE_ID;
        };
    }

    ArenaStats stats(Player p) { return computeStats(p,catalog); }
    int offenseBonus(Player p) { return computeStats(p,catalog).offenseBonus(); }

    static ContentRegistry.WeaponSpec equippedWeaponSpec(Player p,ContentRegistry catalog) {
        var data=p.getPersistentDataContainer();
        String id=data.get(KEY_WEAPON_ID,PersistentDataType.STRING);
        ContentRegistry.WeaponSpec byId=id==null?null:catalog.weapons().get(id);
        if(byId!=null) return byId;
        String name=data.get(KEY_WEAPON_LEGACY,PersistentDataType.STRING);
        if(name!=null) for(var w:catalog.weapons().values()) if(w.name().equals(name)) return w;
        return catalog.weapons().values().stream().findFirst().orElseThrow();
    }

    static ContentRegistry.ArmorSetSpec equippedArmorSpecOrNull(Player p,ContentRegistry catalog) {
        var data=p.getPersistentDataContainer();
        String id=data.get(KEY_ARMOR_ID,PersistentDataType.STRING);
        ContentRegistry.ArmorSetSpec byId=id==null?null:catalog.armors().get(id);
        if(byId!=null) return byId;
        String name=data.get(KEY_ARMOR_LEGACY,PersistentDataType.STRING);
        if(name!=null) for(var a:catalog.armors().values()) if(a.name().equals(name)) return a;
        return null;
    }

    static ContentRegistry.RuneSpec equippedRuneSpecOrNull(Player p,ContentRegistry catalog) {
        var data=p.getPersistentDataContainer();
        String id=data.get(KEY_RUNE_ID,PersistentDataType.STRING);
        ContentRegistry.RuneSpec byId=id==null?null:catalog.runes().get(id);
        if(byId!=null) return byId;
        String name=data.get(KEY_RUNE_LEGACY,PersistentDataType.STRING);
        if(name!=null) for(var r:catalog.runes().values()) if(r.name().equals(name)) return r;
        return null;
    }

    static int[] runeBonuses(ContentRegistry.RuneSpec r) {
        if(r==null) return new int[]{0,0,0,0,0,0};
        return switch(r.id()) {
            case "rune_frost_edge" -> new int[]{0,3,2,0,3,0};
            case "rune_bulwark_start" -> new int[]{15,0,0,12,0,0};
            case "rune_ember_spark" -> new int[]{0,4,0,0,4,0};
            case "rune_gale_step" -> new int[]{0,0,0,0,2,8};
            case "rune_vampiric_dew" -> new int[]{20,2,2,0,0,0};
            case "rune_guard_revenge" -> new int[]{10,2,0,10,0,0};
            case "rune_pierce_mark" -> new int[]{0,3,0,0,5,0};
            case "rune_mana_surge" -> new int[]{0,0,5,0,3,0};
            default -> new int[]{0,2,2,0,2,0};
        };
    }

    static ArenaStats computeStats(Player p,ContentRegistry catalog) {
        boolean blade=p.getPersistentDataContainer().getOrDefault(BLADE,PersistentDataType.LONG,0L)>System.currentTimeMillis();
        var w=equippedWeaponSpec(p,catalog);
        var a=equippedArmorSpecOrNull(p,catalog);
        var r=equippedRuneSpecOrNull(p,catalog);
        int[] rb=runeBonuses(r);
        int maxHp=100+w.hp()+(a!=null?a.hp():0)+rb[0];
        int atk=6+w.atk()+(blade?3:0)+rb[1];
        int sp=6+w.sp()+(a!=null?a.sp():0)+(blade?3:0)+rb[2];
        int arm=(a!=null?a.arm():0)+rb[3];
        int critPct=Math.min(60,5+w.crit()+(a!=null?a.crit():0)+rb[4]);
        int spdPct=w.spd()+(a!=null?a.spd():0)+rb[5];
        return new ArenaStats(w,a,r,maxHp,atk,sp,arm,critPct,spdPct);
    }

    private static void appendStatParts(List<String> parts,int hp,int atk,int sp,int arm,int crit,int spd) {
        if(atk>0) parts.add("ATK +"+atk);
        if(sp>0) parts.add("SP +"+sp);
        if(hp>0) parts.add("HP +"+hp);
        if(arm>0) parts.add("ARM +"+arm);
        if(crit>0) parts.add("暴击 +"+crit+"%");
        if(spd>0) parts.add("移速 +"+spd+"%");
    }

    static String weaponStatSummary(ContentRegistry.WeaponSpec w) {
        List<String> parts=new ArrayList<>();
        parts.add("T"+w.tier());
        appendStatParts(parts,w.hp(),w.atk(),w.sp(),0,w.crit(),w.spd());
        String s=String.join(" · ",parts);
        return !"无".equals(w.traitName())?s+" · 特质："+w.traitName():s;
    }

    static String armorStatSummary(ContentRegistry.ArmorSetSpec a) {
        List<String> parts=new ArrayList<>();
        parts.add("T"+a.tier());
        appendStatParts(parts,a.hp(),0,a.sp(),a.arm(),a.crit(),a.spd());
        String s=String.join(" · ",parts);
        return !"无".equals(a.traitName())?s+" · 特质："+a.traitName():s;
    }

    static String runeBonusSummary(ContentRegistry.RuneSpec r) {
        int[] rb=runeBonuses(r);
        List<String> parts=new ArrayList<>();
        appendStatParts(parts,rb[0],rb[1],rb[2],rb[3],rb[4],rb[5]);
        return parts.isEmpty()?"擂台增幅：无":"擂台增幅："+String.join(" · ",parts);
    }

    private void forge(Player p,HubStore.PlayerProfile s) {
        var page=new Page(p,6,"巴顿 · 擂台工坊 · "+s.coins()+" 灯币");
        Set<String> unlocked=unlockedIds(p);
        var pdc=p.getPersistentDataContainer();
        String eqW=pdc.getOrDefault(KEY_WEAPON_ID,PersistentDataType.STRING,"");
        String eqA=pdc.getOrDefault(KEY_ARMOR_ID,PersistentDataType.STRING,"");
        String eqR=pdc.getOrDefault(KEY_RUNE_ID,PersistentDataType.STRING,"");
        int coins=s.coins();
        int slot=0;
        for(var w:catalog.weapons().values()) option(p,page,slot++,"weapon",ItemStack.of(SkyGear.weaponMaterial(w)),
                archetypeHint(w.archetype()),weaponStatSummary(w),w.id(),"[T"+w.tier()+"] "+w.name(),w.name(),w.recipeCoins(),coins,w.id().equals(eqW),unlocked.contains(w.id()));
        slot=18;
        for(var a:catalog.armors().values()) option(p,page,slot++,"armor",SkyGear.armorIcon(a),
                armorStatSummary(a),null,a.id(),"[T"+a.tier()+"] "+a.name(),a.name(),a.recipeCoins(),coins,a.id().equals(eqA),unlocked.contains(a.id()));
        slot=36;
        for(var r:catalog.runes().values()) option(p,page,slot++,"rune",ItemStack.of(Material.AMETHYST_SHARD),
                runeBonusSummary(r),r.summary(),r.id(),r.name(),r.name(),r.recipeCoins(),coins,r.id().equals(eqR),unlocked.contains(r.id()));
        ArenaStats live=stats(p);
        ItemStack info=ItemStack.of(Material.BOOK);
        info.editMeta(meta->{
            meta.displayName(Component.text("当前实装面板 · 仅限云城擂台",NamedTextColor.GOLD));
            meta.lore(List.of(
                    Component.text(live.shortSummary(),NamedTextColor.GOLD),
                    Component.text("武器：["+live.weapon().archetype()+"] "+live.weapon().name(),NamedTextColor.AQUA),
                    Component.text("战甲："+(live.armor()!=null?live.armor().name():"未装配（见习轻甲）")
                            +" · 符文："+(live.rune()!=null?live.rune().name():"未装配"),NamedTextColor.GRAY),
                    Component.text("暴击 1.5× · 护甲按 ARM/(ARM+100) 减伤 · 不进生存背包",NamedTextColor.DARK_GRAY)));
            meta.addItemFlags(ItemFlag.HIDE_ATTRIBUTES);
        });
        info.setData(DataComponentTypes.TOOLTIP_DISPLAY,HIDE_ATTRS);
        page.add(49,info,()->open(p,"profile"));
        page.add(50,Material.NETHER_STAR,"原生弹窗 · 流派速配","用 Paper 原生弹窗查看并切换四系武器",()->open(p,"forge_dialog"));
        show(p,page);
    }

    private static String archetypeHint(String archetype) {
        return switch(archetype) {
            case "SPEAR" -> "长枪流 · 穿刺与冲锋（2号格：穿云突刺）";
            case "STAFF" -> "法杖流 · 星轨射线（2号格：星轨秘柱）";
            case "CROSSBOW" -> "轻弩流 · 机动连射（2号格：流星贯矢）";
            default -> "重剑流 · 原生举剑弹反（2号格：裂地星斩）";
        };
    }

    private static Set<String> unlockedIds(Player p) {
        var pdc=p.getPersistentDataContainer();
        String raw=pdc.getOrDefault(KEY_UNLOCKED,PersistentDataType.STRING,"");
        Set<String> set=new HashSet<>();
        if(!raw.isEmpty()) for(String id:raw.split(",")) if(!id.isEmpty()) set.add(id);
        for(var k:new NamespacedKey[]{KEY_WEAPON_ID,KEY_ARMOR_ID,KEY_RUNE_ID}) {
            String eq=pdc.get(k,PersistentDataType.STRING);
            if(eq!=null && !eq.isEmpty()) set.add(eq);
        }
        return set;
    }

    private static void markUnlocked(Player p,String id) {
        Set<String> set=unlockedIds(p);
        if(set.add(id)) p.getPersistentDataContainer().set(KEY_UNLOCKED,PersistentDataType.STRING,String.join(",",set));
    }

    void openForgeDialog(Player p,HubStore.PlayerProfile s) {
        if(!Session.ready(p) || p.getWorld()!=sky || p.isDead()) return;
        UUID id=p.getUniqueId();
        UUID token=UUID.randomUUID();
        dialogTokens.put(id,token);
        ArenaStats live=stats(p);
        var curW=live.weapon();
        String armorLabel=live.armor()!=null?"[T"+live.armor().tier()+"] "+live.armor().name():"未装配（见习轻甲）";
        String curRune=live.rune()!=null?live.rune().name():"未装配";
        Set<String> unlocked=unlockedIds(p);

        List<ActionButton> buttons=new ArrayList<>();
        Map<String,String> labels=new LinkedHashMap<>();
        labels.put("GREATSWORD","重剑 · 举剑格挡");
        labels.put("SPEAR","长枪 · 穿刺冲锋");
        labels.put("STAFF","法杖 · 星轨远程");
        labels.put("CROSSBOW","手弩 · 流星连射");
        for(var entry:labels.entrySet()) {
            List<ContentRegistry.WeaponSpec> group=catalog.weapons().values().stream()
                    .filter(w->entry.getKey().equals(w.archetype())).toList();
            var candidate=group.stream().filter(w->unlocked.contains(w.id()))
                    .max(Comparator.comparingInt(ContentRegistry.WeaponSpec::tier))
                    .orElse(group.getFirst());
            boolean isCurrent=entry.getKey().equals(curW.archetype());
            String costTag=unlocked.contains(candidate.id())?"[已解锁免费]":"("+candidate.recipeCoins()+"币)";
            String prefix=isCurrent?"[当前] ":"";
            buttons.add(forgeDialogButton(id,token,prefix+entry.getValue()+" T"+candidate.tier()+" "+costTag,
                    ()->applyOption(p,"weapon",candidate.id(),candidate.name(),candidate.recipeCoins())));
        }
        buttons.add(forgeDialogButton(id,token,"打开完整锻造箱",()->open(p,"forge")));
        buttons.add(forgeDialogButton(id,token,"稍后再来",()->{}));

        String summary="当前配装：["+curW.archetype()+"] "+curW.name()
                +"  |  战甲："+armorLabel
                +"  |  符文："+curRune
                +"\n实时面板："+live.shortSummary()
                +"\n灯币余额："+s.coins()+"（每件仅首次收费，解锁后免费切换）";
        p.showDialog(Dialog.create(factory->factory.empty()
                .base(DialogBase.builder(Component.text("巴顿工坊 · 四系流派速配",NamedTextColor.GOLD))
                        .pause(false).canCloseWithEscape(true)
                        .body(List.of(
                                DialogBody.item(ItemStack.of(Material.ANVIL),null,false,false,24,24),
                                DialogBody.plainMessage(Component.text(summary),300)))
                        .build())
                .type(DialogType.multiAction(buttons,null,2))));
    }

    private ActionButton forgeDialogButton(UUID id,UUID token,String title,Runnable action) {
        var click=DialogAction.customClick((view,audience)->{
            if(!(audience instanceof Player player) || !player.getUniqueId().equals(id)) return;
            if(!plugin.isEnabled()) return;
            Bukkit.getScheduler().runTask(plugin,()->{
                if(!dialogTokens.remove(id,token) || !Session.ready(player) || player.getWorld()!=sky || plugin.returning(player)) return;
                action.run();
            });
        },ClickCallback.Options.builder().uses(1).lifetime(Duration.ofSeconds(90)).build());
        return ActionButton.create(Component.text(title),null,145,click);
    }

    private void option(Player p,Page page,int slot,String type,ItemStack icon,String line1,String line2,String id,String displayTitle,String rawName,int price,int coins,boolean equipped,boolean unlocked) {
        String state=equipped?"★ 当前已装配 · 免费重装":unlocked?"✔ 已解锁 · 免费换装"
                :coins>=price?"✔ 可解锁 · 首次 "+price+" 灯币（解锁后免费切换）":"灯币不足 · 需 "+price+" 灯币（找米娅领委托）";
        NamedTextColor stateColor=equipped?NamedTextColor.YELLOW:unlocked?NamedTextColor.GRAY
                :coins>=price?NamedTextColor.GREEN:NamedTextColor.RED;
        List<Component> lore=new ArrayList<>();
        lore.add(Component.text(line1,NamedTextColor.AQUA));
        if(line2!=null && !line2.isEmpty()) lore.add(Component.text(line2,NamedTextColor.WHITE));
        lore.add(Component.text(state,stateColor));
        icon.editMeta(meta->{
            meta.displayName(Component.text(displayTitle,equipped?NamedTextColor.GREEN:NamedTextColor.GOLD));
            meta.lore(lore);
            meta.addItemFlags(ItemFlag.HIDE_ATTRIBUTES);
        });
        icon.setData(DataComponentTypes.TOOLTIP_DISPLAY,HIDE_ATTRS);
        if(equipped) icon.setData(DataComponentTypes.ENCHANTMENT_GLINT_OVERRIDE,true);
        page.add(slot,icon,()->applyOption(p,type,id,rawName,price));
    }

    private void applyOption(Player p,String type,String id,String name,int price) {
        var uuid=p.getUniqueId();
        var result=db.applyCurrencyDeltaAtomic(uuid,-price,0,"forge:"+id,"forge:"+uuid+":"+id);
        if(result==HubStore.CurrencyTxStatus.INSUFFICIENT_FUNDS) {
            p.sendMessage("灯币不足，去米娅那里看看今日委托。"); return;
        }
        if(result==HubStore.CurrencyTxStatus.SUCCESS) {
            db.addProfessionExp(uuid,type.equals("rune")?"enchanting_runes":"smithing_alchemy",
                    active(db.getProfile(uuid),"MINE")?20:10);
            p.playSound(p,Sound.BLOCK_ANVIL_USE,0.55f,1.1f);
        } else {
            p.playSound(p,Sound.ITEM_ARMOR_EQUIP_IRON,0.55f,1.15f);
        }
        markUnlocked(p,id);
        var data=p.getPersistentDataContainer();
        data.set(idKey(type),PersistentDataType.STRING,id);
        data.remove(switch(type) {
            case "weapon" -> KEY_WEAPON_LEGACY;
            case "armor" -> KEY_ARMOR_LEGACY;
            default -> KEY_RUNE_LEGACY;
        });
        ArenaStats live=stats(p);
        p.sendMessage(Component.text("擂台已装配「"+name+"」 · "+live.shortSummary()+"。",NamedTextColor.GREEN)
                .append(Component.text(" 〔木桩试手〕",NamedTextColor.AQUA).clickEvent(ClickEvent.runCommand("/sky dummy")))
                .append(Component.text(" 〔挑战守卫〕",NamedTextColor.GOLD).clickEvent(ClickEvent.runCommand("/sky court"))));
        if(!court.refreshDummyLoadout(p) && court.isInMatch(p)) {
            p.sendMessage("已保存新配装，下场切磋自动生效。");
        }
    }
}
