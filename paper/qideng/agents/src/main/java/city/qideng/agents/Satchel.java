package city.qideng.agents;

import io.papermc.paper.datacomponent.DataComponentTypes;
import java.util.*;
import org.bukkit.Material;
import org.bukkit.Tag;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;

/** 36 independent cargo positions, followed by six equipment positions. Never a player's inventory. */
final class Satchel {
    static final int SIZE=36, SLOTS=42;
    static final EquipmentSlot[] GEAR={EquipmentSlot.HEAD,EquipmentSlot.CHEST,EquipmentSlot.LEGS,
        EquipmentSlot.FEET,EquipmentSlot.HAND,EquipmentSlot.OFF_HAND};
    static final String[] TITLES={"头部","上装","下装","鞋子","主手","副手"};
    final ItemStack[] slots;
    private Satchel(ItemStack[] snapshot){
        if(snapshot.length!=SLOTS)throw new IllegalArgumentException("bag length");
        slots=new ItemStack[SLOTS];
        for(int i=0;i<SLOTS;i++){
            var item=snapshot[i];
            if(empty(item))continue;
            if(!accepted(item) || i>=SIZE && !fits(i,item))throw new IllegalArgumentException("bad cargo slot");
            slots[i]=item.clone();
        }
    }
    static boolean empty(ItemStack i){return i==null || i.isEmpty();}
    static boolean accepted(ItemStack item){
        if(empty(item)||item.getAmount()<1||item.getAmount()>item.getMaxStackSize())return false;
        if(Tag.ITEMS_SHULKER_BOXES.isTagged(item.getType()) || Tag.ITEMS_BUNDLES.isTagged(item.getType())
                || item.hasData(DataComponentTypes.BUNDLE_CONTENTS)||item.hasData(DataComponentTypes.CONTAINER_LOOT))return false;
        var nested=item.getData(DataComponentTypes.CONTAINER);
        if(nested!=null&&!nested.contents().isEmpty())return false;
        // Do not convert personal map IDs, written pages or private journal tokens into portable storage.
        return switch(item.getType()){
            case FILLED_MAP, WRITABLE_BOOK, WRITTEN_BOOK, KNOWLEDGE_BOOK, COMMAND_BLOCK, STRUCTURE_BLOCK, BARRIER -> false;
            default -> true;
        };
    }
    static boolean ordinary(ItemStack i){
        return !empty(i)&&!i.hasItemMeta()&&i.isSimilar(ItemStack.of(i.getType()));
    }
    static boolean fits(int slot,ItemStack i){
        if(slot<SIZE||slot>=SLOTS||empty(i)||i.getAmount()!=1)return false;
        var gear=GEAR[slot-SIZE];
        if(gear==EquipmentSlot.HAND||gear==EquipmentSlot.OFF_HAND)return true;
        return i.getType().getEquipmentSlot()==gear;
    }
    static Satchel blank(){return new Satchel(new ItemStack[SLOTS]);}
    Satchel copy(){return new Satchel(slots);}
    static Satchel unpack(byte[] raw){
        if(raw==null||raw.length<8||raw.length>1024*1024)throw new IllegalArgumentException("bag size");
        return new Satchel(ItemStack.deserializeItemsFromBytes(raw));
    }
    byte[] pack(){
        var data=ItemStack.serializeItemsAsBytes(slots);
        if(data.length>1024*1024)throw new IllegalArgumentException("物品资料过大，行囊没有改动。");
        return data;
    }
    int used(){
        int n=0;for(int i=0;i<SIZE;i++)if(!empty(slots[i]))n++;
        return n;
    }
    int gear(){
        int n=0;for(int i=SIZE;i<SLOTS;i++)if(!empty(slots[i]))n++;
        return n;
    }
    int count(Material type){
        int n=0;
        for(int i=0;i<SIZE;i++)if(!empty(slots[i])&&slots[i].getType()==type&&ordinary(slots[i]))n+=slots[i].getAmount();
        return n;
    }
    int where(Material type){
        for(int i=0;i<SIZE;i++)if(!empty(slots[i])&&slots[i].getType()==type&&ordinary(slots[i]))return i;
        return -1;
    }
    /** Simulations operate on a disposable copy. Never mutate a displayed stack or a source inventory. */
    boolean take(Material type,int count){
        if(count<1||count(type)<count)return false;
        while(count>0){
            int i=where(type);
            int n=Math.min(slots[i].getAmount(),count);
            remove(i,n);count-=n;
        }
        return true;
    }
    ItemStack remove(int i,int n){
        var item=slots[i];
        if(empty(item)||n<1||item.getAmount()<n)throw new IllegalArgumentException("missing cargo");
        var part=item.clone();part.setAmount(n);
        int left=item.getAmount()-n;
        if(left==0)slots[i]=null;
        else item.setAmount(left);
        return part;
    }
    boolean put(ItemStack item){return accepted(item)&&put(slots,SIZE,item);}
    static boolean put(ItemStack[] target,int limit,ItemStack stack){
        int left=stack.getAmount();
        for(int i=0;i<limit;i++){
            var prev=target[i];
            if(empty(prev)||!prev.isSimilar(stack))continue;
            int n=Math.min(left,Math.max(0,prev.getMaxStackSize()-prev.getAmount()));
            if(n>0){target[i]=prev.clone();target[i].setAmount(prev.getAmount()+n);}
            if((left-=n)==0)return true;
        }
        for(int i=0;i<limit;i++){
            if(!empty(target[i]))continue;
            int n=Math.min(left,stack.getMaxStackSize());
            target[i]=stack.clone();target[i].setAmount(n);
            if((left-=n)==0)return true;
        }
        return false;
    }
    boolean wear(int cargo,boolean offHand){
        if(cargo<0||cargo>=SIZE||empty(slots[cargo]))return false;
        var item=slots[cargo];
        int dest=SIZE+(offHand?5:4);
        if(!offHand)
            for(int i=0;i<4;i++)if(item.getType().getEquipmentSlot()==GEAR[i])dest=SIZE+i;
        var prev=slots[dest];
        slots[dest]=remove(cargo,1);
        return empty(prev)||put(prev);
    }
    boolean stow(int i){
        if(i<SIZE||i>=SLOTS||empty(slots[i]))return false;
        var item=slots[i];slots[i]=null;
        return put(item);
    }
}
