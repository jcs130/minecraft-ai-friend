package city.qideng.agents;

import java.util.*;
import org.bukkit.*;
import org.bukkit.block.Block;
import org.bukkit.entity.*;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.inventory.*;

/** Describes only the current authenticated player's open screen. Never opens a remote inventory. */
final class MenuFacts {
    private MenuFacts(){}
    static boolean permittedStore(Seats.Role role,Block block){
        if(block.getType()==Material.ENDER_CHEST)return true;
        if(block.getType()!=Material.BARREL&&block.getType()!=Material.CHEST)return false;
        if(block.getBlockData() instanceof org.bukkit.block.data.type.Chest chest
                &&chest.getType()!=org.bukkit.block.data.type.Chest.Type.SINGLE)return false;
        String key=block.getWorld().getKey()+"@"+block.getX()+","+block.getY()+","+block.getZ();
        return role.storage().contains(key);
    }
    private static boolean close(Player player,Location at){
        return at!=null&&at.getWorld()==player.getWorld()
            &&Scene.loaded(player.getWorld(),at.getBlockX(),at.getBlockZ())
            &&player.getLocation().distanceSquared(at.toBlockLocation().add(.5,.5,.5))<=20.25;
    }
    private static List<Map<String,Object>> offers(Merchant merchant){
        List<Map<String,Object>> out=new ArrayList<>();
        int length=merchant.getRecipeCount();
        // Include the town specialty which is appended after native offers.
        for(int i=0;i<Math.min(length,12);i++){
            int index=length>12&&i==11?length-1:i;
            var recipe=merchant.getRecipe(index);
            if(recipe==null||recipe.getResult().isEmpty())continue;
            List<Map<String,Object>> pay=new ArrayList<>();
            var items=recipe.getIngredients();
            for(int j=0;j<items.size();j++){
                var cost=j==0?recipe.getAdjustedIngredient1():items.get(j);
                if(cost!=null&&!cost.isEmpty())pay.add(Scene.stack(cost,j));
            }
            if(pay.isEmpty())continue;
            out.add(Map.of("index",index,"remaining",Math.max(0,recipe.getMaxUses()-recipe.getUses()),
                           "buy",pay,"sell",Scene.stack(recipe.getResult(),2)));
        }
        return out;
    }
    static Map<String,Object> read(Player p,Seats.Role role,long revision){
        var view=p.getOpenInventory();
        Inventory top=view.getTopInventory();
        InventoryType type=view.getType();
        var pane=new LinkedHashMap<String,Object>();
        pane.put("revision",revision);
        pane.put("type",type.name());
        switch(type){
            case CRAFTING,WORKBENCH -> {
                if(!(top instanceof CraftingInventory))return Map.of();
                if(type==InventoryType.WORKBENCH){
                    var loc=top.getLocation();
                    if(!close(p,loc)||loc.getBlock().getType()!=Material.CRAFTING_TABLE)return Map.of();
                    pane.put("at",Scene.cell(loc.getBlock()));
                }
            }
            case BARREL,CHEST -> {
                var loc=top.getLocation();
                if(!close(p,loc)||top.getSize()!=27||!(top.getHolder(false) instanceof org.bukkit.block.Container holder)
                        ||!holder.getBlock().equals(loc.getBlock())||!permittedStore(role,loc.getBlock()))return Map.of();
                pane.put("at",Scene.cell(loc.getBlock()));
            }
            case ENDER_CHEST -> {
                if(!p.getEnderChest().equals(top))return Map.of();
            }
            case MERCHANT -> {
                if(!(top instanceof MerchantInventory m)||!(m.getMerchant() instanceof Villager trader)
                        ||!Scene.visible(p,trader,4)||!p.equals(trader.getTrader()))return Map.of();
                pane.put("uuid",trader.getUniqueId());
                pane.put("offers",offers(trader));
                pane.put("selected",m.getSelectedRecipeIndex());
            }
            default -> {return Map.of();}
        }
        pane.put("size",top.getSize());
        pane.put("slots",Scene.contents(top));
        return pane;
    }
}
