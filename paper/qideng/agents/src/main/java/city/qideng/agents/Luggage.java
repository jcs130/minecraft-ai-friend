package city.qideng.agents;

import java.sql.SQLException;
import java.util.*;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.*;
import org.bukkit.entity.Player;
import org.bukkit.event.*;
import org.bukkit.event.inventory.*;
import org.bukkit.inventory.*;
import static city.qideng.agents.Satchel.*;
import static city.qideng.agents.SatchelLedger.Reason;
import static city.qideng.agents.Partners.Seat;

/** A read-only view of one actor. Accepted gestures perform exactly one server-owned move on the next tick. */
final class Luggage implements Listener {
    private final Partners team;
    private final Map<UUID,Window> windows=new HashMap<>();
    private enum Use { MOVE, EQUIP, OFFHAND }
    private static final class Window implements InventoryHolder {
        final Seat seat;
        final Inventory inv;
        final long gen;
        final boolean rich;
        long version;
        boolean opening,pending;
        Use mode=Use.MOVE;
        Window(Seat s,long gen,int portrait) {
            this.seat=s;this.gen=gen;
            rich=city.qideng.ui.Traveller.loaded(s.owner);
            String caption=s.name()+"的行囊";
            if(city.qideng.ui.Desk.width(caption)<86)caption+="  ·  36 格与装备";
            inv=Bukkit.createInventory(this,54,city.qideng.ui.Traveller.bag(s.owner,caption,s.profile.role(),
                s.task.mode.ordinal(),s.notes.stamps(s.profile),portrait));
        }
        @Override public Inventory getInventory(){return inv;}
        void key(int slot,Material icon,String title,String hint){
            var item=ItemStack.of(icon);
            item.editMeta(m->{
                m.displayName(Component.text(title,NamedTextColor.AQUA));
                m.lore(Arrays.stream(hint.split("[|]")).map(w->(Component)Component.text(w,NamedTextColor.GRAY)).toList());
            });
            inv.setItem(slot,item);
        }
        void draw(){
            var bag=seat.stock.bag;
            version=seat.stock.rev;
            for(int i=0;i<SLOTS;i++)inv.setItem(i,empty(bag.slots[i])?null:bag.slots[i].clone());
            for(int i=0;i<GEAR.length;i++)if(empty(bag.slots[SIZE+i])){
                Material icon=switch(i){
                    case 0->Material.LEATHER_HELMET;
                    case 1->Material.LEATHER_CHESTPLATE;
                    case 2->Material.LEATHER_LEGGINGS;
                    case 3->Material.LEATHER_BOOTS;
                    case 4->Material.BRUSH;
                    default->Material.SHIELD;
                };
                String guide=i==5?"点副手，再选行囊里的一件物品":"点穿戴，再选行囊里的物品";
                key(SIZE+i,icon,TITLES[i]+" · 空",guide+"|这是位置提示，不是物品");
                int slot=i;
                inv.getItem(SIZE+i).editMeta(meta->{
                    meta.addItemFlags(ItemFlag.HIDE_ATTRIBUTES,ItemFlag.HIDE_DYE);
                    if(rich)meta.setItemModel(new NamespacedKey("qideng","gear"+slot));
                });
            }
            key(42,Material.CLOCK,"工作模式 · "+seat.task.mode.label,"已用 "+bag.used()+" / 36 格|切换跟随、等候、照料、制作与搬运");
            key(43,Material.OAK_SIGN,"与我说说话","行囊里点物品取回，自己背包里点物品交给我|左键一组，右键一个。点这里与我交谈");
            key(44,Material.ARMOR_STAND,"行装与名字","更换职业、试穿衣服、选声音|已制作 "+seat.stock.made+" 次  ·  已入库 "+seat.stock.shipped+" 次");
            key(45,mode==Use.MOVE?Material.LIME_DYE:Material.CHEST,"取放"+(mode==Use.MOVE?"  ◇":""),"点行囊取回，点自己的物品交给伙伴");
            key(46,mode==Use.EQUIP?Material.LIME_DYE:Material.LEATHER_CHESTPLATE,"穿戴"+(mode==Use.EQUIP?"  ◇":""),"再点一件行囊物品|护具穿在对应部位，其余放主手");
            key(47,mode==Use.OFFHAND?Material.LIME_DYE:Material.LANTERN,"副手"+(mode==Use.OFFHAND?"  ◇":""),"再点一件物品，交给伙伴左手");
            key(48,Material.ARMOR_STAND,"自行换装","伙伴挑选行囊中的普通护具补齐空位|不替换已穿戴的装备");
            key(49,Material.CRAFTING_TABLE,"做点东西","选择一个生活配方，只用伙伴行囊里的普通材料");
            key(50,Material.BARREL,"仓库协作","在自己的宅地选择一只私有箱子");
            key(51,Material.WRITABLE_BOOK,"同行手记","一起完成过的事情");
            key(52,Material.COMPASS,"返回伙伴","打开伙伴手册");
            key(53,Material.OAK_DOOR,"合上行囊","物品按伙伴身份保存");
        }
    }
    Luggage(Partners team){this.team=team;Bukkit.getPluginManager().registerEvents(this,team.plugin);}
    void leave(Seat s){
        var w=windows.get(s.owner.getUniqueId());
        if(w!=null && w.seat==s){
            windows.remove(s.owner.getUniqueId(),w);
            if(s.owner.getOpenInventory().getTopInventory()==w.inv)s.owner.closeInventory();
        }
        s.window=null;
    }
    boolean opened(Seat s){return windows.containsKey(s.owner.getUniqueId());}
    boolean canTrade(Seat s){
        return team.stocked(s)&&team.generation(s.owner,s.body)>0&&Scene.visible(s.owner,s.body,5)
            &&s.body.hasLineOfSight(s.owner)&&s.body.isTrackedBy(s.owner)&&!s.owner.isSleeping();
    }
    private boolean current(Window w){
        var s=w.seat;
        return windows.get(s.owner.getUniqueId())==w&&canTrade(s)&&team.generation(s.owner,s.body)==w.gen;
    }
    void open(Seat s){
        var p=s.owner;
        if(!canTrade(s)){p.sendMessage("请在生存模式靠近自己的伙伴，再打开行囊。");return;}
        if(opened(s)||!p.getItemOnCursor().isEmpty()||p.getOpenInventory().getType()!=InventoryType.CRAFTING){
            p.sendMessage("请先关闭其他容器，放下光标上的物品。");return;
        }
        s.window=null;
        var w=new Window(s,team.generation(p,s.body),team.models.portrait(s));
        w.draw();
        windows.put(p.getUniqueId(),w);
        w.opening=true;
        try{p.openInventory(w.inv);}
        finally{
            w.opening=false;
            if(p.getOpenInventory().getTopInventory()!=w.inv)windows.remove(p.getUniqueId(),w);
        }
    }
    @EventHandler(priority=EventPriority.HIGHEST) public void opening(InventoryOpenEvent e){
        if(e.getInventory().getHolder() instanceof Window w&&(!w.opening||w.seat.owner!=e.getPlayer()||!current(w)))e.setCancelled(true);
    }
    @EventHandler public void closed(InventoryCloseEvent e){
        if(e.getInventory().getHolder() instanceof Window w&&e.getPlayer()==w.seat.owner)
            windows.remove(w.seat.owner.getUniqueId(),w);
    }
    @EventHandler public void dragged(InventoryDragEvent e){
        if(e.getView().getTopInventory().getHolder() instanceof Window)e.setCancelled(true);
    }
    @EventHandler public void moved(InventoryMoveItemEvent e){
        if(e.getSource().getHolder() instanceof Window||e.getDestination().getHolder() instanceof Window)e.setCancelled(true);
    }
    @EventHandler(priority=EventPriority.HIGHEST,ignoreCancelled=true) public void clicked(InventoryClickEvent e){
        if(!(e.getView().getTopInventory().getHolder() instanceof Window w))return;
        e.setCancelled(true);
        var p=w.seat.owner;
        if(p!=e.getWhoClicked() || w.pending || !current(w) || !empty(e.getCursor()) ||
                (e.getClick()!=ClickType.LEFT&&e.getClick()!=ClickType.RIGHT))return;
        boolean ours=e.getClickedInventory()==w.inv;
        int slot=e.getSlot();
        if(slot<0||ours&&slot>=54||!ours&&(slot>=36||e.getClickedInventory()!=p.getInventory()))return;
        var before=e.getCurrentItem()==null?null:e.getCurrentItem().clone();
        boolean one=e.getClick()==ClickType.RIGHT;
        w.pending=true;
        Bukkit.getScheduler().runTask(team.plugin,()->{
            w.pending=false;
            if(p.getOpenInventory().getTopInventory()!=w.inv)return;
            if(!current(w)){p.closeInventory();return;}
            try{
                var seen=ours?w.inv.getItem(slot):p.getInventory().getItem(slot);
                if(w.version==w.seat.stock.rev && empty(p.getItemOnCursor()) && Objects.equals(before,seen)){
                    if(ours)choose(w,slot,one);
                    else give(w.seat,slot,one);
                }
                if(current(w)&&p.getOpenInventory().getTopInventory()==w.inv){w.draw();p.updateInventory();}
            }catch(IllegalArgumentException ex){
                p.sendMessage("这件物品暂时不能放进行囊。");p.closeInventory();
            }catch(Exception err){p.closeInventory();team.fault(p,err);p.sendMessage("行囊暂停操作，请联系服主核对。");}
        });
    }
    private void choose(Window w,int i,boolean one) throws SQLException {
        var s=w.seat;
        var p=s.owner;
        if(i>=SLOTS){
            if(i>=45&&i<=47){w.mode=Use.values()[i-45];return;}
            if(i==48){autoDress(s);return;}
            p.closeInventory();
            String tab=switch(i){case 42->"work";case 43->"chats";case 44->"role";case 49->"make";case 50->"bins";case 51->"diary";case 52->"travel";default->"";};
            if(!tab.isEmpty())team.cards.show(s,tab);
            return;
        }
        var next=s.stock.bag.copy();
        if(empty(next.slots[i]))return;
        if(i>=SIZE || w.mode!=Use.MOVE){
            boolean ok=i>=SIZE?next.stow(i):next.wear(i,w.mode==Use.OFFHAND);
            if(!ok){p.sendMessage("行囊没有空位放下原来的装备。");return;}
            team.stores.exchange(p,s.stock,next,i>=SIZE?Reason.STOW:Reason.WEAR,null);
            dress(s);return;
        }
        var returning=next.remove(i,one?1:next.slots[i].getAmount());
        var inv=p.getInventory();
        var after=inv.getStorageContents();
        if(!put(after,after.length,returning)){p.sendMessage("你身上放不下，物品还在伙伴行囊里。");return;}
        team.stores.exchange(p,s.stock,next,Reason.RECEIVE,()->inv.setStorageContents(after));
    }
    void give(Seat s,int slot,boolean one) throws SQLException {
        if(!canTrade(s)||slot<0||slot>=36)return;
        var p=s.owner;
        var inv=p.getInventory();
        var source=inv.getItem(slot);
        if(empty(source))return;
        if(!accepted(source)){p.sendMessage("套装容器、私人地图与写过的书留在你自己身上吧。");return;}
        var next=s.stock.bag.copy();
        var part=source.clone();if(one)part.setAmount(1);
        if(!next.put(part)){p.sendMessage("伙伴的行囊已经装不下了。");return;}
        var remain=source.clone(); remain.setAmount(source.getAmount()-part.getAmount());
        team.stores.exchange(p,s.stock,next,Reason.DEPOSIT,()->inv.setItem(slot,empty(remain)?null:remain));
    }
    void autoDress(Seat s) throws SQLException {
        if(!canTrade(s))return;
        var next=s.stock.bag.copy();
        int changed=0;
        for(int place=0;place<4;place++){
            if(!empty(next.slots[SIZE+place]))continue;
            int best=-1;
            for(int i=0;i<SIZE;i++){
                var item=next.slots[i];
                if(!ordinary(item)||!fits(SIZE+place,item))continue;
                if(best<0||item.getType().getMaxDurability()>next.slots[best].getType().getMaxDurability())best=i;
            }
            if(best>=0&&next.wear(best,false))changed++;
        }
        if(changed==0){CompanionDuty.message(s,"没有能补齐空位的普通护具。");return;}
        team.stores.exchange(s.owner,s.stock,next,Reason.WEAR,null);
        dress(s);CompanionDuty.message(s,"挑好了，刚穿上 "+changed+" 件护具。");
    }
    void dress(Seat s){
        if(s.body==null||!team.stocked(s))return;
        // Client presentation is not an extra inventory or a second source of death drops.
        var body=s.body;
        Bukkit.getScheduler().runTaskLater(team.plugin,()->{
            if(!team.stocked(s)||s.body!=body||team.generation(s.owner,body)<=0||!body.isTrackedBy(s.owner))return;
            var items=new EnumMap<EquipmentSlot,ItemStack>(EquipmentSlot.class);
            for(int i=0;i<GEAR.length;i++){
                var it=s.stock.bag.slots[SIZE+i];
                items.put(GEAR[i],empty(it)?new ItemStack(Material.AIR):it.clone());
            }
            s.owner.sendEquipmentChange(body,items);
        },3);
    }
}
