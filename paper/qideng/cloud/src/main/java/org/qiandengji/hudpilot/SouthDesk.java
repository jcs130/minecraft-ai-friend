package org.qiandengji.hudpilot;

import java.util.List;
import org.bukkit.*;
import org.bukkit.entity.*;
import org.bukkit.inventory.ItemStack;
import org.bukkit.util.Transformation;
import org.joml.Quaternionf;
import org.joml.Vector3f;

/** Temporary receiving booth on the unused west edge of the original south bridge. */
final class SouthDesk {
    private final Location floor;
    private final List<Display> parts;
    private SouthDesk(Location base,List<Display> parts){floor=base;this.parts=parts;}
    static void place(Location at,List<Display> parts) {
        if(at.getX()!=.5||at.getY()!=97||at.getZ()!=99.5)return;
        var base=at.clone().subtract(3.4,0,0);
        for(int x=-5;x<=-1;x++)for(int z=98;z<=101;z++){
            var w=at.getWorld();
            if(!w.isChunkLoaded(x>>4,z>>4)||!w.getBlockAt(x,96,z).getType().isSolid())return;
            for(int y=97;y<=101;y++)if(!w.getBlockAt(x,y,z).isEmpty())return;
        }
        new SouthDesk(base,parts).build();
    }
    private void put(Display part,float w,float h,float d){
        part.setInvulnerable(true);part.setPersistent(false);part.setGravity(false);
        part.setTransformation(new Transformation(new Vector3f(),new Quaternionf(),new Vector3f(w,h,d),new Quaternionf()));
        part.addScoreboardTag("qd_sky_desk");
        part.setViewRange(.78f);
        parts.add(part);
    }
    private void block(Material block,double x,double y,double z,float w,float h,float d){
        var pane=floor.getWorld().spawn(floor.clone().add(x-w/2,y,z-d/2),BlockDisplay.class,e->e.setBlock(block.createBlockData()));
        put(pane,w,h,d);
        if(block==Material.OCHRE_FROGLIGHT)pane.setBrightness(new Display.Brightness(15,15));
    }
    private void prop(Material item,double x,double y,double z,float scale){
        var pane=floor.getWorld().spawn(floor.clone().add(x,y,z),ItemDisplay.class,e->e.setItemStack(ItemStack.of(item)));
        put(pane,scale,scale,scale);
    }
    private void build(){
        for(int side:new int[]{-1,1}){
            double x=side*1.36;
            for(double z:new double[]{-.85,1.02}){
                block(Material.POLISHED_DEEPSLATE,x,0,z,.32f,.32f,.32f);
                block(Material.STRIPPED_DARK_OAK_LOG,x,.32,z,.18f,2.87f,.18f);
                block(Material.STRIPPED_CHERRY_LOG,x,2.91,z,.28f,.2f,.28f);
            }
            block(Material.CHISELED_COPPER,x,3.07,.08,.36f,.16f,2.46f);
            block(Material.WARPED_PLANKS,side*1.77,3.35,.08,.43f,.25f,2.82f);
            block(Material.GOLD_BLOCK,side*1.8,3.6,.08,.20f,.07f,2.87f);
            block(Material.DARK_OAK_PLANKS,side*1.08,2.86,1.23,.045f,.42f,.045f);
            block(Material.OCHRE_FROGLIGHT,side*1.08,2.49,1.23,.24f,.37f,.24f);
            block(Material.CHISELED_COPPER,side*1.08,2.435,1.23,.26f,.055f,.26f);
        }
        block(Material.DARK_OAK_PLANKS,0,3.14,.08,3.97f,.16f,2.78f);
        block(Material.WARPED_PLANKS,0,3.3,.08,3.84f,.18f,2.75f);
        block(Material.OXIDIZED_CUT_COPPER,0,3.48,.08,3.15f,.2f,2.2f);
        block(Material.WARPED_PLANKS,0,3.68,.08,2.43f,.17f,1.42f);
        block(Material.CHISELED_COPPER,0,3.85,.08,2.05f,.17f,.46f);
        block(Material.DARK_OAK_PLANKS,0,0,1.04,1.96f,.82f,.56f);
        block(Material.WARPED_PLANKS,0,.16,1.335,1.76f,.55f,.04f);
        block(Material.STRIPPED_CHERRY_LOG,0,.82,1.04,2.26f,.11f,.79f);
        block(Material.CHISELED_BOOKSHELF,-.68,.93,1.04,.51f,.26f,.37f);
        prop(Material.COMPASS,0,.45,1.39,.51f);
        prop(Material.WRITABLE_BOOK,.59,1.16,1.09,.56f);
    }
}
