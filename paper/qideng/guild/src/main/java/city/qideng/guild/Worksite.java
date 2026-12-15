package city.qideng.guild;

import java.util.*;
import city.qideng.guild.Charter.*;
import org.bukkit.*;
import org.bukkit.block.Block;
import org.bukkit.block.data.*;
import org.bukkit.block.data.type.Piston;
import org.bukkit.entity.Player;
import org.bukkit.event.*;
import org.bukkit.event.block.*;
import org.bukkit.event.entity.EntityExplodeEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.persistence.PersistentDataType;
import static city.qideng.guild.Ledger.*;
import static city.qideng.guild.Desk.*;

/** Relative plans never claim land, fill blocks, pay for existing structures or override protection. */
final class Worksite implements Listener {
    private static final Set<Material> LIGHTS=Set.of(Material.LANTERN,Material.SOUL_LANTERN,Material.TORCH,
        Material.WALL_TORCH,Material.SOUL_TORCH,Material.SOUL_WALL_TORCH);
    private final Jobs jobs;
    private final Guild g;
    private final Map<UUID,Pulse> circuits=new HashMap<>();
    Worksite(Jobs jobs) {
        this.jobs=jobs; g=jobs.g;
        Bukkit.getScheduler().runTaskTimer(g,this::monitor,1,1);
    }
    void forget(UUID id) { circuits.remove(id); }
    private record Tile(int x,int y,int z) {
        static Tile of(Block b) { return new Tile(b.getX(),b.getY(),b.getZ()); }
        static Tile parse(String s) {
            String[] v=s.split(",");
            return new Tile(Integer.parseInt(v[0]),Integer.parseInt(v[1]),Integer.parseInt(v[2]));
        }
        static Tile absolute(Field f,int[] offset) {
            return new Tile(f.anchorX+offset[0],f.anchorY+offset[1],f.anchorZ+offset[2]);
        }
        String token() { return x+","+y+","+z; }
        int[] relative(Field f) { return new int[]{x-f.anchorX,y-f.anchorY,z-f.anchorZ}; }
        Block loaded(World world) {
            return world.isChunkLoaded(x>>4,z>>4) && y>=world.getMinHeight() && y<world.getMaxHeight()?
                world.getBlockAt(x,y,z):null;
        }
        boolean near(Player p) {
            var l=p.getLocation();
            return Math.abs(x-l.getX())<=32 && Math.abs(z-l.getZ())<=32 && Math.abs(y-l.getY())<=24;
        }
    }
    private static Material kind(Block b) { return b.getType()==Material.OAK_WALL_SIGN?Material.OAK_SIGN:b.getType(); }
    private NamespacedKey key(Block b) {
        return new NamespacedKey(g,"work_"+(b.getX()&15)+"_"+b.getY()+"_"+(b.getZ()&15));
    }
    private boolean owned(Field f,Block b) {
        return b!=null && f.ticket.equals(b.getChunk().getPersistentDataContainer().get(key(b),PersistentDataType.STRING)) &&
            kind(b).name().equals(f.placed.get(Tile.of(b).token()));
    }
    private void clear(Block b) {
        if(b.getWorld()!=g.world || !b.getWorld().isChunkLoaded(b.getX()>>4,b.getZ()>>4)) return;
        var data=b.getChunk().getPersistentDataContainer();
        var k=key(b);
        if(data.has(k)) data.remove(k);
    }
    void end(Field f) {
        for(String token:f.placed.keySet()) {
            Block b=Tile.parse(token).loaded(g.world);
            if(b!=null && f.ticket.equals(b.getChunk().getPersistentDataContainer().get(key(b),PersistentDataType.STRING))) clear(b);
        }
    }
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void breakTile(BlockBreakEvent e) { clear(e.getBlock()); }
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void blown(EntityExplodeEvent e) { e.blockList().forEach(this::clear); }
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void blockBlown(BlockExplodeEvent e) { e.blockList().forEach(this::clear); }
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void extend(BlockPistonExtendEvent e) { e.getBlocks().forEach(this::clear); }
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void retract(BlockPistonRetractEvent e) { e.getBlocks().forEach(this::clear); }
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void placed(BlockPlaceEvent e) {
        if(!e.canBuild() || e.getBlock().getWorld()!=g.world) return;
        Block b=e.getBlockPlaced(); clear(b);
        if(!jobs.eligible(e.getPlayer())) return;
        Field f=jobs.field(e.getPlayer()); Goal s=jobs.step(f);
        if(s==null) return;
        Material m=kind(b);
        if(s.goal().equals("lanterns")) {
            if(!LIGHTS.contains(m)) return;
        } else {
            if(s.site()==null) return;
            var plan=g.charter.works().get(s.site());
            if(plan==null || !f.anchored || !plan.inside(Tile.of(b).relative(f))
                || !plan.palette().contains(m) && !plan.parts().containsKey(m)) return;
        }
        remember(e.getPlayer(),f,b,m);
    }
    private void remember(Player p,Field signed,Block b,Material expected) {
        Tile tile=Tile.of(b);
        Bukkit.getScheduler().runTask(g,()->{
            if(!jobs.eligible(p) || p.getWorld()!=g.world || !tile.near(p)) return;
            Field f=jobs.field(p);
            if(f==null || !f.key().equals(signed.key()) || tile.loaded(g.world)==null || kind(b)!=expected) return;
            if(f.placed.size()>=768 && !f.placed.containsKey(tile.token())) return;
            b.getChunk().getPersistentDataContainer().set(key(b),PersistentDataType.STRING,f.ticket);
            Field d=jobs.draft(p,f);
            d.placed.put(tile.token(),expected.name());
            // Replacing a component invalidates the earlier output tests.
            if(jobs.step(d).goal().equals("redstone")) {
                d.pulsed.clear();
                forget(p.getUniqueId());
            }
            if(jobs.step(d).goal().equals("lanterns") && lights(d,p)>=jobs.step(d).target()) {
                jobs.credit(p,d.key(),jobs.step(d).target());
                end(d);
            }
        });
    }
    private int lights(Field f,Player p) {
        int count=0;
        for(String k:f.placed.keySet()) {
            Tile t=Tile.parse(k);
            if(t.near(p) && owned(f,t.loaded(g.world)) && ++count>=jobs.step(f).target()) break;
        }
        return count;
    }
    private void pin(Player p,String key) {
        Field f=jobs.validate(p,key);
        var plan=g.charter.works().get(jobs.step(f).site());
        check(g.playing(p) && plan!=null && !f.anchored && g.runs.of(p)==null,"请先在主世界空地登记。");
        Block foot=p.getLocation().getBlock();
        int x=foot.getX()-plan.size()[0]/2,y=foot.getY()-1-plan.deck(),z=foot.getZ();
        check(y>=g.world.getMinHeight() && y+plan.size()[1]+1<g.world.getMaxHeight(),"此处高度不适合这张图纸。");
        for(int i=0;i<plan.size()[0];i++) for(int j=0;j<plan.size()[2];j++) {
            Location l=new Location(g.world,x+i,y,z+j);
            check(l.isChunkLoaded() && g.world.getWorldBorder().isInside(l),"请在已加载的平地重新登记。");
            for(int k=0;k<plan.size()[1];k++) {
                l.setY(y+k);
                check(g.frontier.outsideEstate(l),"这里有建筑保护范围。请换一片能建设的空地。");
            }
        }
        g.db.update(p.getUniqueId(),"stake "+f.job,(u,c)->{
            var d=u.field;
            d.anchored=true; d.anchorX=x; d.anchorY=y; d.anchorZ=z;
        });
        jobs.notices.show(p,g.charter.find(f.job));
    }
    private static final class Pulse {
        final Tile input;
        final String key;
        final int stop;
        final boolean lever;
        final Set<String> raised=new HashSet<>();
        boolean started,released;
        Pulse(Field f,Tile from,boolean lever) {
            input=from; key=f.key(); stop=Bukkit.getCurrentTick()+200; this.lever=lever;
        }
    }
    @EventHandler(priority=EventPriority.MONITOR)
    public void tap(PlayerInteractEvent e) {
        if(e.getAction()!=Action.RIGHT_CLICK_BLOCK || e.getHand()!=EquipmentSlot.HAND
            || e.useInteractedBlock()==Event.Result.DENY || !jobs.eligible(e.getPlayer())) return;
        Block input=e.getClickedBlock();
        Player p=e.getPlayer();
        if(input==null || input.getWorld()!=g.world || input.getLocation().distanceSquared(p.getLocation())>49) return;
        Field f=jobs.field(p); Goal s=jobs.step(f);
        if(s==null || !f.anchored) return;
        if(s.goal().equals("road") && input.getType()==Material.GRASS_BLOCK && e.getItem()!=null &&
            Tag.ITEMS_SHOVELS.isTagged(e.getItem().getType()) && g.charter.works().get(s.site()).inside(Tile.of(input).relative(f))) {
            remember(p,f,input,Material.DIRT_PATH); return;
        }
        if(!s.goal().equals("redstone") || !owned(f,input)) return;
        Plan plan=g.charter.works().get(s.site());
        Material type=input.getType();
        if(!plan.parts().containsKey(type) || (type!=Material.LEVER && type!=Material.STONE_BUTTON)) return;
        Tile start=Tile.of(input);
        UUID id=p.getUniqueId();
        if(((Powerable)input.getBlockData()).isPowered()) {
            Pulse pulse=circuits.get(id);
            if(pulse!=null && pulse.lever && pulse.started && pulse.input.equals(start)) pulse.released=true;
            return;
        }
        for(Output out:plan.outputs()) {
            Block b=Tile.absolute(f,out.offset()).loaded(g.world);
            if(!owned(f,b) || b.getType()!=out.kind() || on(b)) return;
        }
        if(!parts(f,plan)) return;
        circuits.put(id,new Pulse(f,start,type==Material.LEVER));
    }
    private static boolean on(Block b) {
        var state=b.getBlockData();
        return state instanceof Piston a && a.isExtended() || state instanceof Lightable light && light.isLit();
    }
    private boolean parts(Field f,Plan plan) {
        Map<Material,Integer> counts=new EnumMap<>(Material.class);
        for(String pos:f.placed.keySet()) {
            Block b=Tile.parse(pos).loaded(g.world);
            if(owned(f,b)) counts.merge(b.getType(),1,Integer::sum);
        }
        return plan.parts().entrySet().stream().allMatch(e->counts.getOrDefault(e.getKey(),0)>=e.getValue());
    }
    private void monitor() {
        if(!g.active || g.db.failed() || circuits.isEmpty()) return;
        for(var entry:List.copyOf(circuits.entrySet())) {
            var p=Bukkit.getPlayer(entry.getKey());
            Pulse pulse=entry.getValue();
            if(p==null || !g.playing(p) || pulse.stop<Bukkit.getCurrentTick() || !pulse.input.near(p)
                || !observe(p,pulse)) circuits.remove(entry.getKey(),pulse);
        }
    }
    private boolean observe(Player p,Pulse pulse) {
        Field f=jobs.matches(p,"redstone");
        if(f==null || !pulse.key.equals(f.key())) return false;
        Block control=pulse.input.loaded(g.world);
        if(!owned(f,control) || !(control.getBlockData() instanceof Powerable power)) return false;
        if(!pulse.started && !power.isPowered()) return false;
        pulse.started=true;
        if(!pulse.lever && !power.isPowered()) pulse.released=true;
        var plan=g.charter.works().get(jobs.step(f).site());
        boolean down=pulse.released && !power.isPowered();
        for(Output out:plan.outputs()) {
            Tile tile=Tile.absolute(f,out.offset());
            Block b=tile.loaded(g.world);
            // During retraction the BASE briefly becomes a moving-piston block. Wait for the
            // original base to return, then require the signed component and its resting state.
            if(b!=null && b.getType()==Material.MOVING_PISTON && pulse.raised.contains(tile.token())) {
                down=false;
                continue;
            }
            if(!owned(f,b) || b.getType()!=out.kind()) return false;
            if(on(b)) {
                if(power.isPowered()) pulse.raised.add(tile.token());
                down=false;
            }
        }
        if(!down || pulse.raised.size()!=plan.outputs().size()) return true;
        if(parts(f,plan)) {
            jobs.draft(p,f).pulsed.addAll(pulse.raised);
            p.sendMessage("✦ 已看到全部指定输出接通、复位。可以在工地验收了。");
        }
        return false;
    }
    private boolean clearAbove(Block b) {
        for(int h=1;h<=2;h++) {
            Block above=b.getRelative(0,h,0);
            if(!above.isPassable() || above.isLiquid() || Tag.FIRE.isTagged(above.getType())) return false;
        }
        return true;
    }
    static int connected(boolean[][] walk,int[] start,int[] end) {
        if(!walk[start[0]][start[2]] || !walk[end[0]][end[2]]) return 0;
        ArrayDeque<int[]> queue=new ArrayDeque<>();
        queue.add(new int[]{start[0],start[2]});
        boolean[][] seen=new boolean[walk.length][walk[0].length];
        int total=0;
        while(!queue.isEmpty()) {
            int[] pos=queue.removeFirst();
            int x=pos[0],z=pos[1];
            if(x<0 || x>=seen.length || z<0 || z>=seen[x].length || !walk[x][z] || seen[x][z]) continue;
            seen[x][z]=true; total++;
            queue.add(new int[]{x+1,z}); queue.add(new int[]{x-1,z});
            queue.add(new int[]{x,z+1}); queue.add(new int[]{x,z-1});
        }
        return seen[end[0]][end[2]]?total:0;
    }
    private void deck(Field f,Goal s,Plan plan) {
        int width=plan.size()[0],depth=plan.size()[2],total=0;
        boolean[][] walk=new boolean[width][depth];
        for(int x=0;x<width;x++) for(int z=0;z<depth;z++) {
            Block b=new Tile(f.anchorX+x,f.anchorY+plan.deck(),f.anchorZ+z).loaded(g.world);
            if(owned(f,b) && plan.palette().contains(kind(b)) && clearAbove(b)) {
                walk[x][z]=true; total++;
            }
        }
        if(s.goal().equals("road")) {
            int required=(int)Math.ceil(width*depth*s.target()/100.0);
            check(total>=required,"铺装 "+total+" / "+required+"。路面上方留两格净空。");
        } else {
            int joined=connected(walk,plan.start(),plan.finish());
            check(joined>=s.target(),"合格桥面 "+total+" 格，两岸连通 "+joined+" / "+s.target()+"。检查桥头和净空。");
        }
    }
    private void build(Field f,Goal s,Plan plan) {
        int count=0,peak=0,fences=0,signs=0,boxes=0;
        for(String token:f.placed.keySet()) {
            Tile t=Tile.parse(token); Block b=t.loaded(g.world);
            if(!owned(f,b) || !plan.palette().contains(kind(b))) continue;
            count++;
            int height=t.y-f.anchorY-plan.deck();
            if(height>peak) peak=height;
            if(height>=4 && kind(b)==Material.OAK_FENCE) fences++;
            if(height>=3 && kind(b)==Material.OAK_SIGN) signs++;
            if(height>=3 && kind(b)==Material.CHEST) boxes++;
        }
        check(count>=s.target(),"现场合格构件 "+count+" / "+s.target()+"。只算接单后自己新增的图纸材料。");
        if(s.site().equals("sky_view"))
            check(peak>=4 && fences>=4 && signs>=1 && boxes>=1,
                "平台请在地面三格以上留一块橡木告示牌、一只箱子，四格以上的橡木栏杆至少四根。");
        else check(peak>=3,"岗亭还需要至少三格高。");
    }
    private void verify(Player p,String key) {
        Field f=jobs.validate(p,key); Goal s=jobs.step(f);
        check(g.playing(p) && s!=null && f.anchored,"请先在主世界登记工地。");
        Plan plan=g.charter.works().get(s.site());
        Tile head=new Tile(f.anchorX,f.anchorY,f.anchorZ);
        check(head.near(p) && new Tile(f.anchorX+plan.size()[0]-1,f.anchorY,f.anchorZ+plan.size()[2]-1).near(p),
            "请先回到工地附近。");
        for(int x=0;x<plan.size()[0];x++) for(int z=0;z<plan.size()[2];z++)
            check(g.world.isChunkLoaded((f.anchorX+x)>>4,(f.anchorZ+z)>>4),"场地没有完整加载，请走到中间。");
        switch(s.goal()) {
            case "build" -> build(f,s,plan);
            case "bridge","road" -> deck(f,s,plan);
            case "redstone" -> {
                if(f.stage>0) deck(f,g.charter.find(f.job).at(0),plan);
                check(parts(f,plan),"还有元件没装齐。请按施工图备齐部件。");
                for(Output output:plan.outputs()) {
                    var t=Tile.absolute(f,output.offset());
                    var b=t.loaded(g.world);
                    check(owned(f,b) && kind(b)==output.kind() && !on(b) && f.pulsed.contains(t.token()),
                        "请在 "+t.token()+" 核对指定输出，再亲自操作开关完成一轮通断。");
                }
            }
            default -> throw new Refused("请查看当前阶段。");
        }
        jobs.credit(p,key,s.target());
        if(jobs.step(jobs.field(p))==null) end(f);
        jobs.notices.show(p,g.charter.find(f.job));
    }
    String explain(Goal s) {
        return switch(s.goal()) {
            case "lanterns" -> "在可建设的地方亲手放 "+s.target()+" 支火把或灯笼，需同时在你周围 32 格内点亮。";
            case "build" -> "新增 "+s.target()+" 格图纸用料。"+(s.site().equals("sky_view")?
                "平台高至少三格，放橡木牌和箱子，高四格起设四根橡木栏杆。":"岗亭高至少三格。");
            case "road" -> "铺满 3×7 方格的 80%（17 格）。路面用石砖、圆石、安山岩或铲出的土径，上方两格净空。";
            case "bridge" -> "在河岸之间铺出 "+s.target()+" 格连通桥面，须连通指定桥头，上方两格净空。";
            default -> "照图装齐元件，亲手按动开关，让指定输出从关闭到接通再复位。拉杆须十秒内再拨回。";
        };
    }
    void controls(Desk.Panel b,Player p,Field f,Goal s) {
        if(s.goal().equals("lanterns")) {
            b.line("仍点亮   "+lights(f,p)+" / "+s.target(),TEAL);
            return;
        }
        Plan plan=g.charter.works().get(s.site());
        String key=f.key();
        if(!f.anchored) {
            b.line("自选允许建设的空地。脚下为北边中点，地面向南（+Z）展开，宽 "+plan.size()[0]+" 格，长 "+plan.size()[2]+" 格。登记不圈地。",GOLDEN);
            b.key("在脚下登记",q->pin(q,key));
        } else {
            String bounds=f.anchorX+","+(f.anchorY+plan.deck())+","+f.anchorZ+" 至 "+
                (f.anchorX+plan.size()[0]-1)+","+(f.anchorY+plan.deck())+","+(f.anchorZ+plan.size()[2]-1);
            b.line("地面  "+bounds,TEAL);
            b.key("现场验收",null,TEAL,q->verify(q,key));
        }
        b.key("施工图",q->{
            var a=g.desk.new Panel(q);
            a.badge(Material.BRICKS,"北侧起步，向南延展","宽 "+plan.size()[0]+"   高 "+plan.size()[1]+"   长 "+plan.size()[2]);
            if(s.goal().equals("build")) a.line("橡木板、原木、围栏、楼梯、台阶、石砖、圆石、玻璃板、灯笼。观景塔另算橡木告示牌、箱子。");
            if(plan.start().length>0) {
                a.line("桥面可用橡木板、石砖和"+(s.site().equals("north_river")?"安山岩台阶。":"橡木台阶。"));
                if(f.anchored) a.line("桥头 "+Tile.absolute(f,plan.start()).token()+" → "+Tile.absolute(f,plan.finish()).token(),TEAL);
            }
            if(!plan.parts().isEmpty()) {
                a.line(s.site().equals("drawbridge")?"黏性活塞 ×2，红石灯、拉杆各一，红石线 ×8。":"活塞与红石灯各二，石按钮 ×1，红石线 ×8。");
                if(f.anchored) for(Output o:plan.outputs()) {
                    var t=Tile.absolute(f,o.offset());
                    a.line((o.kind()==Material.REDSTONE_LAMP?"灯  ":"活塞  ")+t.token()+(f.pulsed.contains(t.token())?" ✓":""),TEAL);
                }
            }
            if(s.goal().equals("road")) a.line(explain(s));
            a.key("返回工单",m->jobs.notices.show(m,g.charter.find(f.job))).open("公会  /  施工图");
        });
    }
}
