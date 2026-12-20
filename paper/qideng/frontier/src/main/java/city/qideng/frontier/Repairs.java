package city.qideng.frontier;

import java.util.*;
import org.bukkit.*;
import org.bukkit.block.*;
import org.bukkit.block.data.*;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.block.*;
import org.bukkit.event.entity.EntityExplodeEvent;
import org.bukkit.event.player.PlayerBucketEmptyEvent;
import org.bukkit.event.world.*;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.util.BoundingBox;

/** Creeper-only, in the opted-in Frontier overworld. Main thread throughout. */
final class Repairs implements Listener {
    // Limit the serialized STRING to comfortably below the NBT UTF length limit.
    private static final int MAX_PER_CHUNK=256;
    private static final int PER_TICK=128;
    private final Frontier plugin;
    private final NamespacedKey key;
    private final int seconds;
    private final Map<Long,Queue> loaded=new LinkedHashMap<>();
    private int holes, restored, replaced;
    private record Pos(int x,int y,int z) {
        Pos(Block b) { this(b.getX()&15,b.getY(),b.getZ()&15); }
    }
    private record Entry(long due,BlockData original) {}
    private record Change(Block block,BlockData original) {}

    private final class Queue {
        final Chunk chunk;
        final Map<Pos,Entry> pending=new LinkedHashMap<>();
        long next=Long.MAX_VALUE;
        boolean broken;

        Queue(Chunk chunk) {
            this.chunk=chunk;
            String stored=chunk.getPersistentDataContainer().get(key,PersistentDataType.STRING);
            if(stored==null) return;
            try {
                for(String line:stored.split("\n")) {
                    String[] f=line.split(" ",5);
                    Pos pos=new Pos(Integer.parseInt(f[0]),Integer.parseInt(f[1]),Integer.parseInt(f[2]));
                    if (pos.x<0 || pos.x>15 || pos.z<0 || pos.z>15 || pos.y<chunk.getWorld().getMinHeight()
                        || pos.y>=chunk.getWorld().getMaxHeight() || pending.size()>=MAX_PER_CHUNK)
                        throw new IllegalArgumentException();
                    BlockData data=Bukkit.createBlockData(f[4]);
                    if (!repairable(data)) throw new IllegalArgumentException();
                    long due=Long.parseLong(f[3]);
                    pending.put(pos,new Entry(due,data));
                    next=Math.min(next,due);
                }
            } catch(RuntimeException problem) {
                broken=true;
                pending.clear();
                plugin.getLogger().warning("Preserving unreadable repair queue at "+chunk.getX()+","+chunk.getZ());
            }
        }
        void save() {
            if(broken) return;
            var pdc=chunk.getPersistentDataContainer();
            if(pending.isEmpty()) { pdc.remove(key); return; }
            StringBuilder lines=new StringBuilder();
            pending.forEach((p,e)->lines.append(p.x).append(' ').append(p.y).append(' ').append(p.z)
                .append(' ').append(e.due).append(' ').append(e.original.getAsString()).append('\n'));
            pdc.set(key,PersistentDataType.STRING,lines.toString());
        }
    }

    Repairs(Frontier plugin,int seconds) {
        this.plugin=plugin;
        this.seconds=seconds;
        key=new NamespacedKey(plugin,"creeper_repair_v1");
        Bukkit.getPluginManager().registerEvents(this,plugin);
        Bukkit.getScheduler().runTaskTimer(plugin,this::tick,10,5);
    }

    void start(World w) {
        for(Chunk chunk:w.getLoadedChunks()) remember(chunk);
        plugin.getLogger().info("REPAIR creeperSeconds="+seconds+" pending="+pending());
    }
    private void remember(Chunk c) {
        if (Frontier.managed(c.getWorld()) && c.getPersistentDataContainer().has(key))
            loaded.computeIfAbsent(c.getChunkKey(),ignored->new Queue(c));
    }
    @EventHandler public void load(ChunkLoadEvent e) { remember(e.getChunk()); }
    @EventHandler(priority=EventPriority.MONITOR, ignoreCancelled=true)
    public void unload(ChunkUnloadEvent e) {
        if (Frontier.managed(e.getWorld())) loaded.remove(e.getChunk().getChunkKey());
    }

    // No tiles, inventories, crops, gravity blocks, mechanisms, ores or multi-block objects.
    // Unhandled materials stay in place and are never converted into a second item source.
    private static boolean repairable(BlockData data) {
        Material m=data.getMaterial();
        if (!m.isBlock() || !m.isSolid() || m.hasGravity() || data.getAsString().length()>200
            || data instanceof org.bukkit.block.data.type.Bed
            || data instanceof Waterlogged water && water.isWaterlogged()) return false;
        String name=m.name();
        return Tag.PLANKS.isTagged(m) || Tag.LOGS.isTagged(m) || Tag.STAIRS.isTagged(m)
            || Tag.SLABS.isTagged(m) || Tag.WALLS.isTagged(m) || Tag.FENCES.isTagged(m)
            || Tag.WOOL.isTagged(m) || name.endsWith("_BRICKS") || name.endsWith("_TERRACOTTA")
            || name.endsWith("_CONCRETE") || name.endsWith("_STAINED_GLASS") ||
            switch(m) {
                case DIRT, GRASS_BLOCK, PODZOL, COARSE_DIRT, ROOTED_DIRT, MYCELIUM, DIRT_PATH,
                     CLAY, MUD, PACKED_MUD, MOSS_BLOCK, SNOW_BLOCK, STONE, COBBLESTONE, MOSSY_COBBLESTONE,
                     DEEPSLATE, COBBLED_DEEPSLATE, ANDESITE, DIORITE, GRANITE, TUFF, CALCITE, DRIPSTONE_BLOCK,
                     SANDSTONE, RED_SANDSTONE, BLACKSTONE, END_STONE, NETHERRACK, BRICKS,
                     GLASS, TERRACOTTA, QUARTZ_BLOCK, SMOOTH_STONE, PRISMARINE, DARK_PRISMARINE -> true;
                default -> false;
            };
    }

    @EventHandler(priority=EventPriority.HIGHEST, ignoreCancelled=true)
    public void blast(EntityExplodeEvent event) {
        if (seconds<=0 || !(event.getEntity() instanceof Creeper) || !Frontier.managed(event.getLocation().getWorld()))
            return;
        // TownGuard and other normal listeners have already removed protected locations.
        List<Change> changes=new ArrayList<>();
        for(Block b:event.blockList()) {
            BlockData original=b.getBlockData();
            if (repairable(original) && !(b.getState(false) instanceof TileState)
                && !Heritage.protectedAt(b.getWorld(),b.getX(),b.getY(),b.getZ()))
                changes.add(new Change(b,original));
        }
        event.blockList().clear();
        if(changes.isEmpty()) return;
        // Respect late cancellation. The original blast still applies its normal entity effects.
        Bukkit.getScheduler().runTask(plugin,()->{
            if (event.isCancelled()) return;
            long due=System.currentTimeMillis()+seconds*1000L;
            Set<Queue> touched=new HashSet<>();
            List<Block> remove=new ArrayList<>();
            for (Change change:changes) {
                Block b=change.block;
                if(!b.getWorld().isChunkLoaded(b.getX()>>4,b.getZ()>>4) || !b.getBlockData().equals(change.original))
                    continue;
                Chunk c=b.getChunk();
                Queue q=loaded.computeIfAbsent(c.getChunkKey(),ignored->new Queue(c));
                if(q.broken || q.pending.size()>=MAX_PER_CHUNK) continue;
                q.pending.put(new Pos(b),new Entry(due,change.original));
                q.next=Math.min(q.next,due);
                touched.add(q);
                remove.add(b);
            }
            touched.forEach(Queue::save);
            for(Block b:remove) b.setType(Material.AIR,false);
            if(!remove.isEmpty()) holes++;
        });
    }

    private void changed(Block b) {
        if (!Frontier.managed(b.getWorld())) return;
        Queue q=loaded.get(Chunk.getChunkKey(b.getX()>>4,b.getZ()>>4));
        if(q!=null && q.pending.remove(new Pos(b))!=null) { replaced++; q.save(); }
    }
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true) public void place(BlockPlaceEvent e) {
        changed(e.getBlock());
        if(e instanceof BlockMultiPlaceEvent m) for(var s:m.getReplacedBlockStates()) changed(s.getBlock());
    }
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true) public void bucket(PlayerBucketEmptyEvent e) {
        changed(e.getBlock());
    }
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true) public void broken(BlockBreakEvent e) {
        changed(e.getBlock());
    }
    private void tick() {
        int budget=PER_TICK;
        long now=System.currentTimeMillis();
        var iter=loaded.values().iterator();
        while (iter.hasNext() && budget>0) {
            Queue q=iter.next();
            if (!q.chunk.isLoaded()) { iter.remove(); continue; }
            if(q.broken || !q.chunk.isEntitiesLoaded()) continue;
            if(q.pending.isEmpty()) { iter.remove(); continue; }
            if(q.next>now) continue;
            q.next=Long.MAX_VALUE;
            int before=q.pending.size();
            var blocks=q.pending.entrySet().iterator();
            while(blocks.hasNext() && budget>0) {
                var entry=blocks.next();
                if(entry.getValue().due>now) {
                    q.next=Math.min(q.next,entry.getValue().due);
                    continue;
                }
                Pos pos=entry.getKey();
                Block b=q.chunk.getBlock(pos.x,pos.y,pos.z);
                if (!b.isEmpty()) { replaced++; blocks.remove(); continue; }
                if (!b.getWorld().getNearbyEntities(BoundingBox.of(b),e->e instanceof LivingEntity).isEmpty()) {
                    q.next=Math.min(q.next,now+500);
                    continue;
                }
                b.setBlockData(entry.getValue().original,false);
                blocks.remove();
                restored++;
                budget--;
            }
            if (q.pending.size()!=before) q.save();
            if (budget==0) q.next=now;
            if(q.pending.isEmpty()) iter.remove();
        }
    }
    private int pending() { return loaded.values().stream().mapToInt(q->q.pending.size()).sum(); }
    String status() {
        return "repairSeconds="+seconds+" holes="+holes+" restored="+restored+" replaced="+replaced+
            " loadedPending="+pending();
    }
}
