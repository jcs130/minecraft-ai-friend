package city.qideng.agents;

import city.qideng.residents.Residents;
import city.qideng.session.Session;
import java.util.*;
import org.bukkit.*;
import org.bukkit.block.Block;
import org.bukkit.entity.*;
import org.bukkit.inventory.*;
import org.bukkit.util.BoundingBox;

/** Small player-local scene. The agent has no block lookup at arbitrary coordinates. */
final class Scene {
    private Scene() {}
    static List<Double> xyz(Location p){return List.of(p.getX(),p.getY(),p.getZ());}
    static List<Integer> cell(Block b){return List.of(b.getX(),b.getY(),b.getZ());}
    static boolean danger(Material m){
        return switch(m){
            case CACTUS,FIRE,SOUL_FIRE,MAGMA_BLOCK,LAVA,WATER,POWDER_SNOW,CAMPFIRE,SOUL_CAMPFIRE,
                    SWEET_BERRY_BUSH,WITHER_ROSE,POINTED_DRIPSTONE,NETHER_PORTAL,END_PORTAL,END_GATEWAY -> true;
            default -> false;
        };
    }
    static boolean clear(Block b){
        return b.isPassable()&&!b.isLiquid()&&!danger(b.getType())&&!b.getBlockData().getAsString().contains("waterlogged=true");
    }
    static boolean walkable(Block feet){
        Block floor=feet.getRelative(0,-1,0);
        return floor.getType().isOccluding()&&floor.isSolid()&&!danger(floor.getType())
            && clear(feet)&&clear(feet.getRelative(0,1,0));
    }
    static boolean loaded(World w,int x,int z){return w.isChunkLoaded(x>>4,z>>4);}
    static boolean withinLoaded(Location start,Location end){
        World w=start.getWorld();
        if(end.getWorld()!=w||start.distanceSquared(end)>16*16)return false;
        // All touched chunks, even at a diagonal corner, must be present before tracing.
        int x1=start.getBlockX()>>4,x2=end.getBlockX()>>4,z1=start.getBlockZ()>>4,z2=end.getBlockZ()>>4;
        for(int cx=Math.min(x1,x2);cx<=Math.max(x1,x2);cx++)
            for(int cz=Math.min(z1,z2);cz<=Math.max(z1,z2);cz++)if(!w.isChunkLoaded(cx,cz))return false;
        return true;
    }
    static boolean visible(Player p,LivingEntity e,int range){
        return e!=p&&e.isValid()&&!e.isDead()&&!e.isInvisible()&&p.canSee(e)
            && (!(e instanceof Player other)||Session.ready(other)&&other.getGameMode()!=GameMode.SPECTATOR)
            &&p.getWorld()==e.getWorld()&&p.getLocation().distanceSquared(e.getLocation())<=range*range
            &&withinLoaded(p.getLocation(),e.getLocation())&&p.hasLineOfSight(e);
    }
    static Map<String,Object> stack(ItemStack stack,int slot){
        Map<String,Object> item=new LinkedHashMap<>();
        item.put("slot",slot);
        item.put("itemId",stack.getType().getKey().toString());
        item.put("count",stack.getAmount());
        item.put("edible",stack.getType().isEdible());
        item.put("block",stack.getType().isBlock());
        item.put("max",stack.getMaxStackSize());
        boolean plain=!stack.hasItemMeta()&&stack.isSimilar(ItemStack.of(stack.getType()));
        item.put("plain",plain);
        if(!plain){
            // Opaque equality witness for the merchant output. Never serialize lore, books or PDC to the wire.
            try{
                byte[] digest=java.security.MessageDigest.getInstance("SHA-256").digest(stack.asOne().serializeAsBytes());
                item.put("variant",HexFormat.of().formatHex(digest,0,16));
            }catch(java.security.NoSuchAlgorithmException impossible){throw new IllegalStateException(impossible);}
        }
        return item;
    }
    static List<Map<String,Object>> contents(Inventory inv){
        List<Map<String,Object>> rows=new ArrayList<>();
        for(int i=0;i<inv.getSize();i++){
            var s=inv.getItem(i);
            if(s!=null&&!s.isEmpty())rows.add(stack(s,i));
        }
        return rows;
    }
    static Map<String,Object> observe(Player p, Residents residents, boolean terrain, Seats.Role role,long revision) {
        var row=new LinkedHashMap<String,Object>();
        Location l=p.getLocation();
        row.put("position",xyz(l));
        row.put("eyeHeight",p.getEyeHeight());row.put("yaw",l.getYaw());row.put("pitch",l.getPitch());
        row.put("health",p.getHealth());row.put("food",p.getFoodLevel());
        row.put("air",p.getRemainingAir());row.put("fireTicks",p.getFireTicks());
        row.put("onGround",p.isOnGround());row.put("inWater",p.isInWater());
        row.put("alive",!p.isDead());row.put("level",p.getLevel());
        row.put("day",p.getWorld().isDayTime());row.put("rain",p.getWorld().hasStorm());
        row.put("selectedSlot",p.getInventory().getHeldItemSlot());
        row.put("inventory",contents(p.getInventory()));
        var view=p.getOpenInventory();
        row.put("menu",view.getType().name());
        row.put("menuRevision",revision);
        row.put("pane",MenuFacts.read(p,role,revision));
        if(view.getType()==org.bukkit.event.inventory.InventoryType.CRAFTING){
            row.put("crafting",contents(view.getTopInventory()));
        }
        if(!view.getCursor().isEmpty())row.put("cursor",stack(view.getCursor(),-1));
        if(p.isDead())return row;
        if(terrain) {
            var entities=new ArrayList<Map<String,Object>>();
            var obstacles=new ArrayList<BoundingBox>();
            for(var obj:p.getNearbyEntities(12,8,12)){
                if(!(obj instanceof LivingEntity who)||!visible(p,who,12))continue;
                obstacles.add(who.getBoundingBox());
                if(entities.size()>=40)continue;
                var seen=new LinkedHashMap<String,Object>();
                seen.put("uuid",who.getUniqueId());seen.put("entityId",who.getEntityId());
                seen.put("type",who.getType().getKey().toString());
                seen.put("position",xyz(who.getLocation()));
                seen.put("hostile",who instanceof Enemy);
                seen.put("eyeHeight",who.getEyeHeight());
                if(who instanceof Player other)seen.put("name",other.getName());
                if(who instanceof Villager){
                    String id=residents.characterId(who.getUniqueId());
                    if(id!=null){
                        seen.put("displayName",residents.residentName(who.getUniqueId()));
                        seen.put("characterId",id);
                        seen.put("bodyGeneration",residents.bodyGeneration(who.getUniqueId()));
                    }
                }
                entities.add(seen);
            }
            row.put("entities",entities);
            var cells=ground(p,l,obstacles);
            row.put("walkCells",cells);
            row.put("stepEdges",steps(p,cells,obstacles));
            row.put("focus",focus(p,role));
        }
        return row;
    }
    private static Map<String,Object> focus(Player p,Seats.Role role){
        var eye=p.getEyeLocation();
        if(!withinLoaded(eye,eye.clone().add(eye.getDirection().multiply(5))))return Map.of();
        var h=p.rayTraceBlocks(4.5,FluidCollisionMode.NEVER);
        if(h==null||h.getHitBlock()==null||h.getHitBlockFace()==null)return Map.of();
        Block b=h.getHitBlock();
        var face=h.getHitBlockFace();
        if(!loaded(b.getWorld(),b.getX()+face.getModX(),b.getZ()+face.getModZ()))return Map.of();
        Block next=b.getRelative(face);
        return Map.of("at",cell(b),"face",h.getHitBlockFace().name(),"hit",List.of(h.getHitPosition().getX(),
                h.getHitPosition().getY(),h.getHitPosition().getZ()),"block",b.getType().getKey().toString(),
                "storeAllowed",MenuFacts.permittedStore(role,b),"breakSpeed",b.getBreakSpeed(p),"next",cell(next),"nextEmpty",next.isEmpty());
    }
    // Only connect two already visible, dry, walkable cells. Do not expose
    // hidden blocks or use another world, structure query or chunk ticket.
    // Each pair is [lowIndex, highIndex] into this sample's walkCells.
    private static List<List<Integer>> steps(Player p,List<List<Integer>> cells,List<BoundingBox> obstacles){
        if(!p.isOnGround() || !p.isValid() || p.isInsideVehicle() || p.isGliding()
            || p.isSwimming() || p.isFlying() || p.isSneaking() || p.getFoodLevel()<=6
            || p.getFreezeTicks()>0 || p.getWidth()>.61 || p.getHeight()>1.81
            || p.hasPotionEffect(org.bukkit.potion.PotionEffectType.LEVITATION)
            || p.hasPotionEffect(org.bukkit.potion.PotionEffectType.SLOW_FALLING)
            || p.hasPotionEffect(org.bukkit.potion.PotionEffectType.JUMP_BOOST)) return List.of();
        World w=p.getWorld();
        List<List<Integer>> edges=new ArrayList<>();
        for(int i=0;i<cells.size();i++){
            var low=cells.get(i);
            int x=low.getFirst(),y=low.get(1),z=low.get(2);
            if(y+3>=w.getMaxHeight())continue;
            for(int j=0;j<cells.size();j++){
                var high=cells.get(j);
                int dx=high.getFirst(),dz=high.get(2);
                if(high.get(1)!=y+1 || Math.abs(dx-x)+Math.abs(dz-z)!=1)continue;
                // A standing jump peaks just above 1.25 blocks. A low beam
                // above either endpoint invalidates the entire transition.
                if(!clear(w.getBlockAt(x,y+2,z)) || !clear(w.getBlockAt(x,y+3,z))
                        || !clear(w.getBlockAt(dx,y+3,dz)))continue;
                var sweep=new BoundingBox(Math.min(x,dx)+.18,y,Math.min(z,dz)+.18,
                        Math.max(x,dx)+.82,y+3.10,Math.max(z,dz)+.82);
                if(obstacles.stream().noneMatch(sweep::overlaps))edges.add(List.of(i,j));
            }
        }
        return edges;
    }
    private static List<List<Integer>> ground(Player p,Location center,List<BoundingBox> obstructions){
        List<List<Integer>> cells=new ArrayList<>();
        World w=center.getWorld(); int base=center.getBlockY();
        for(int x=center.getBlockX()-3;x<=center.getBlockX()+3;x++)
            for(int z=center.getBlockZ()-3;z<=center.getBlockZ()+3;z++){
                var at=new Location(w,x+.5,base+.24,z+.5);
                if(!withinLoaded(center,at)||!w.getWorldBorder().isInside(at))continue;
                for(int off:new int[]{0,1,-1}){
                    int y=base+off;
                    if(y<=w.getMinHeight()||y+1>=w.getMaxHeight())continue;
                    at.setY(y+.24);
                    if(!p.hasLineOfSight(at))continue;
                    Block feet=w.getBlockAt(x,y,z);
                    if(!walkable(feet)) continue;
                    BoundingBox box=new BoundingBox(x+.18,y,z+.18,x+.82,y+1.85,z+.82);
                    if(obstructions.stream().noneMatch(box::overlaps))cells.add(cell(feet));
                    break;
                }
            }
        return cells;
    }
}
