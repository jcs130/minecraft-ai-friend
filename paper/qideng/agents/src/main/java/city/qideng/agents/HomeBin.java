package city.qideng.agents;

import java.sql.SQLException;
import java.util.*;
import org.bukkit.*;
import org.bukkit.block.Block;
import org.bukkit.block.Container;
import org.bukkit.block.data.type.Chest;
import org.bukkit.inventory.ItemStack;
import org.bukkit.loot.Lootable;
import org.bukkit.persistence.PersistentDataType;
import static city.qideng.agents.Partners.Seat;
import static city.qideng.agents.Satchel.*;
import static city.qideng.agents.CompanionDuty.*;

/** A session capability for one owner-designated physical container, not coordinates alone. */
final class HomeBin {
    record Key(Location at,Material material,String marker,String stamp,long generation) {}
    record Delivery(boolean ship, Material kind, Key key, long expires, long rev, int limit, WorkshopOrder.Job job) {}
    private final NamespacedKey id,token;
    private final Partners team;
    HomeBin(Partners team){
        this.team=team;
        id=new NamespacedKey(team.plugin,"companion-bin");
        token=new NamespacedKey(team.plugin,"companion-move");
    }
    private static String number(){return UUID.randomUUID().toString();}
    private static boolean plausible(String value){return value!=null&&value.matches("[a-f0-9-]{36}");}
    private static String value(Container c,NamespacedKey k){return c.getPersistentDataContainer().get(k,PersistentDataType.STRING);}
    private Container box(Seat s,Location at){
        if(!team.stocked(s)||!team.duty.atHome(s)||s.body==null||at==null||s.owner.getWorld()!=at.getWorld()
                ||s.body.getWorld()!=at.getWorld()||!at.isChunkLoaded()||!Scene.withinLoaded(s.owner.getLocation(),at)
                || !Scene.withinLoaded(s.body.getLocation(),at))return null;
        Block b=at.getBlock();
        if(!team.duty.field.owns(s,b) || (b.getType()!=Material.CHEST&&b.getType()!=Material.BARREL))return null;
        if(b.getBlockData() instanceof Chest chest&&chest.getType()!=Chest.Type.SINGLE)return null;
        if(!(b.getState() instanceof Container tile)||tile.isLocked()||tile instanceof Lootable l&&l.getLootTable()!=null
                ||tile.getInventory().getSize()!=27 || !tile.getInventory().getViewers().isEmpty())return null;
        if(b.getType()==Material.CHEST&&b.getRelative(0,1,0).getType().isOccluding())return null;
        return tile;
    }
    boolean bind(Seat s) throws SQLException {
        if(!team.luggage.canTrade(s)||!team.duty.atHome(s)){
            message(s,"和我一起回到自己家的院内，站在要用的箱子旁。");return false;
        }
        var b=s.owner.getTargetBlockExact(4,FluidCollisionMode.NEVER);
        var tile=b==null?null:box(s,b.getLocation());
        if(tile==null){
            message(s,"请看向院内四格以内、没有人打开的普通单箱或木桶。门廊补给桶不参与。");return false;
        }
        String marker=value(tile,id),stamp=value(tile,token);
        if(marker==null && stamp==null){
            marker=number();stamp=number();
            var pdc=tile.getPersistentDataContainer();
            pdc.set(id,PersistentDataType.STRING,marker);
            pdc.set(token,PersistentDataType.STRING,stamp);
            if(!tile.update(false,false))return false;
            team.stores.registerBin(marker,s.profile.actor(),stamp);
        }
        if(!plausible(marker)||!plausible(stamp)||!team.stores.checkBin(marker,s.profile.actor(),stamp)){
            message(s,"这只箱子的标记对不上。我没拿里面的东西。");return false;
        }
        team.duty.follow(s);
        s.bin=new Key(b.getLocation(),b.getType(),marker,stamp,team.generation(s.owner,s.body));
        s.revision++;
        message(s,"记下这只家用箱了。只在这次同行中有效，取放仍按你选的任务来。");
        return true;
    }
    void revoke(Seat s){
        if(s.delivery!=null || s.task.mode==Mode.STORE || s.task.mode==Mode.WORK)team.duty.follow(s);
        s.delivery=null;s.bin=null;s.revision++;
    }
    private Container check(Seat s,Key key) throws SQLException {
        if(key==null||s.bin!=key||key.generation<1||key.generation!=team.generation(s.owner,s.body))return null;
        var tile=box(s,key.at);
        if(tile==null||tile.getType()!=key.material||!key.marker.equals(value(tile,id))||!key.stamp.equals(value(tile,token))
                ||!team.stores.checkBin(key.marker,s.profile.actor(),key.stamp))return null;
        return tile;
    }
    static final List<Material> INPUTS=List.of(Material.WHEAT,Material.OAK_LOG,Material.OAK_PLANKS,Material.COAL,
        Material.STICK,Material.COBBLESTONE,Material.SUGAR_CANE,Material.IRON_INGOT);
    static final Set<Material> CROPS=Set.of(Material.WHEAT,Material.WHEAT_SEEDS,Material.CARROT,Material.POTATO,
        Material.POISONOUS_POTATO,Material.BEETROOT,Material.BEETROOT_SEEDS);
    void fetch(Seat s,WorkshopOrder.Job job) throws SQLException {
        if(!team.luggage.canTrade(s)||check(s,s.bin)==null||job.needed()<1||job.needed()>8||!INPUTS.contains(job.ingredient())){
            message(s,"家用箱子不可用，没有取材料。");return;
        }
        team.duty.reset(s);
        s.delivery=new Delivery(false,job.ingredient(),s.bin,System.currentTimeMillis()+13000,s.stock.rev,job.needed(),job);
        s.task.mode=Mode.STORE;
        message(s,"还缺"+Cookbook.cn(job.ingredient())+" ×"+job.needed()+"，我去指定的箱子取。");
    }
    void order(Seat s,boolean ship,Material kind) throws SQLException {
        if(ship?kind!=null:!INPUTS.contains(kind))return;
        if(!team.luggage.canTrade(s)){
            message(s,"先靠近我，保持五格以内，别让门和墙隔开我们。");return;
        }
        if(s.bin==null||check(s,s.bin)==null){
            message(s,s.bin==null?"先在自家院内指定箱子。":
                    "先在自家院内指定箱子。旧箱已更换、被占用或不在视野内。");return;
        }
        team.duty.reset(s);
        s.delivery=new Delivery(ship,kind,s.bin,System.currentTimeMillis()+13000,s.stock.rev,8,null);
        s.task.mode=Mode.STORE;
        message(s,ship?"我把自己行囊里的普通农产送过去。":"我去拿一份"+Cookbook.cn(kind)+"，最多八个。");
    }
    private void stop(Seat s,String text){
        s.delivery=null;
        team.duty.follow(s);
        message(s,text);
    }
    boolean pulse(Seat s,long now) throws SQLException {
        var d=s.delivery;
        if(d==null || now>=d.expires || team.luggage.opened(s) || !team.stocked(s) || s.stock.rev!=d.rev){
            stop(s,"这次搬运已经停止。");return false;
        }
        var tile=check(s,d.key);
        if(tile==null){
            revoke(s);
            message(s,"箱子被换过、正在使用或已经离开家，先重新指定吧。");return false;
        }
        var target=d.key.at.clone().add(.5,.5,.5);
        if(s.owner.getLocation().distanceSquared(target)>81 || !s.owner.hasLineOfSight(s.body)
                || !Cookbook.sees(s.owner.getEyeLocation(),target,tile.getBlock())){
            stop(s,"请留在能看见我和箱子的地方。");return false;
        }
        if(s.body.getLocation().distanceSquared(target)>7.84||!team.duty.field.owns(s,s.body.getLocation().getBlock())
                || !Cookbook.sees(s.body.getEyeLocation(),target,tile.getBlock())){
            walk(s.body);
            s.body.getPathfinder().moveTo(target,.96);return true;
        }
        still(s.body);s.body.lookAt(target);
        var next=s.stock.bag.copy();
        var source=tile.getSnapshotInventory();
        var proposed=source.getStorageContents();
        int moved=0;
        if(d.ship){
            for(int i=0;i<SIZE;i++){
                var item=next.slots[i];
                if(!ordinary(item)||!CROPS.contains(item.getType()))continue;
                if(!put(proposed,proposed.length,item)){stop(s,"箱子放不下，所有收成都还在我的行囊里。");return false;}
                moved+=item.getAmount();
                next.slots[i]=null;
            }
        }else{
            for(int i=0;i<proposed.length && moved<d.limit;i++){
                var item=proposed[i];
                if(!ordinary(item)||item.getType()!=d.kind)continue;
                int n=Math.min(d.limit-moved,item.getAmount());
                var sample=item.clone();sample.setAmount(n);
                if(!next.put(sample)){stop(s,"行囊装不下，东西全部留在箱里。");return false;}
                proposed[i]=null;
                if(n<item.getAmount()){proposed[i]=item.clone();proposed[i].setAmount(item.getAmount()-n);}
                moved+=n;
            }
        }
        if(d.job!=null && (moved!=d.limit||d.job.generation()!=d.key.generation||now>=d.job.expires())){
            stop(s,"箱子里的材料凑不齐，这次没有拿。");return false;
        }
        if(moved==0){stop(s,d.ship?"行囊里还没有能入库的普通农产。":"这只箱子里没有指定的普通材料。");return false;}
        var confirmed=check(s,d.key);
        if(confirmed==null || !Arrays.equals(confirmed.getInventory().getContents(),source.getContents())){
            stop(s,"箱子刚有变化，这次没动。");return false;
        }
        String receipt=number();
        source.setStorageContents(proposed);
        tile.getPersistentDataContainer().set(token,PersistentDataType.STRING,receipt);
        team.stores.exchange(s.owner,s.stock,next,d.ship?SatchelLedger.Reason.SHIP:SatchelLedger.Reason.FETCH,()->{
            team.stores.changeBin(d.key.marker,s.profile.actor(),d.key.stamp,receipt);
            if(!tile.update(false,false))throw new SQLException("chest not applied");
            var observed=(Container)tile.getBlock().getState();
            if(!receipt.equals(value(observed,token))||!Arrays.equals(observed.getInventory().getContents(),source.getContents()))
                throw new SQLException("chest receipt missing");
        });
        s.bin=new Key(d.key.at,d.key.material,d.key.marker,receipt,d.key.generation);
        s.body.swingMainHand();
        if(d.job!=null){team.workshop.walk(s,d.job);return true;}
        stop(s,d.ship?"已将 "+moved+" 件农产放进指定箱。":"拿到了 "+Cookbook.cn(d.kind)+" ×"+moved+"，已经收进行囊。");
        return true;
    }
}
