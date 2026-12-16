package city.qideng.guild;

import java.awt.image.BufferedImage;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.MessageDigest;
import java.util.*;
import java.util.zip.*;
import javax.imageio.ImageIO;
import org.bukkit.*;
import org.bukkit.block.*;
import org.bukkit.block.banner.Pattern;
import org.bukkit.block.sign.Side;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.hanging.*;
import org.bukkit.event.player.*;
import org.bukkit.inventory.*;
import org.bukkit.inventory.meta.MapMeta;
import org.bukkit.map.MapView;
import org.bukkit.persistence.PersistentDataType;
import static net.kyori.adventure.text.Component.text;
import static city.qideng.guild.Desk.*;

/** A conservation edition, not a bridge to the original server's inventories or accounts. */
final class Heritage implements Listener {
    static final String ROOM="84896dc86a4b8a214d48cb428e6b866d84f4ef87cf2179606eb4395ef0077cd1";
    static final String HALL="f489d6274f4503a71eebe2f030cb61e39a6c2c6589ca23083ac1c9f8c6c9358c";
    static final String CHANNEL="qideng:album";
    static final String LABEL="萌萌的樱花公会";
    static final int[] PORCH={-44,75,-16}, WALK={-45,75,8};
    record Relic(String material,int amount,int slot,String name,boolean glow,int map,List<String> pages) {}
    record Frame(int x,int y,int z,int face,int turn,boolean light,Relic item) {}
    record Pennant(String pattern,String color) {}
    record Flag(int x,int y,int z,List<Pennant> patterns) {}
    record Plaque(int x,int y,int z,List<String> front,List<String> back) {}
    record Cabinet(int x,int y,int z,List<Relic> stacks) {}
    record Hall(int format,String owner,String title,List<Frame> frames,List<Flag> banners,List<Plaque> signs,List<Cabinet> barrels) {}
    record Receipt(String identity,List<Integer> maps,List<UUID> bodies) {}
    private record Mount(int x,int y,int z,BlockFace face,boolean light,int turn,Relic relic,int tile) {}
    private final Guild g;
    private final Path folder;
    final NamespacedKey exhibit;
    private final List<Mount> mounts=new ArrayList<>();
    private final List<UUID> bodies=new ArrayList<>();
    private final List<PaperPrint> brushes=new ArrayList<>();
    private final List<MapView> maps=new ArrayList<>();
    private final List<byte[]> prints=new ArrayList<>();
    final int[] palette;
    private Hall hall,privateCopy;
    private byte[][] heirloom,exhibitPrint;
    private static final String DISPLAY="878c6c0c68d697199de348876a4ef2f647a1cce42848f01131da05b1eb58228f";
    private UUID custodian;
    private byte[] cartography;
    static boolean requested(Path dir) {
        return List.of("room.qhr","hall.qmh","custodian.seal","garden.qgd","heritage.once","heritage.installed").stream().anyMatch(n->Files.exists(dir.resolve(n)));
    }
    Heritage(Guild g) {
        this.g=g;
        folder=g.getDataFolder().toPath();
        exhibit=new NamespacedKey(g,"portrait");
        palette=PaperPrint.colors();
    }
    private static void check(boolean condition,String reason) throws IOException {
        if(!condition) throw new IOException(reason);
    }
    static String sha(byte[] raw) throws Exception {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(raw));
    }
    private byte[] asset(String file,String hash,int max) throws Exception {
        Path p=folder.resolve(file);
        check(Files.isRegularFile(p,LinkOption.NOFOLLOW_LINKS) && Files.size(p)<=max,"missing or oversized photo edition "+file);
        byte[] raw=Files.readAllBytes(p);
        check(hash.equals(sha(raw)),"incorrect digest for "+file);
        return raw;
    }
    private void parse() throws Exception {
        hall=Ledger.JSON.fromJson(new String(asset("room.qhr",ROOM,8192),StandardCharsets.UTF_8),Hall.class);
        check(hall.format==2 && hall.owner==null && hall.title==null && hall.frames.size()==7 && hall.signs.size()==4
            && hall.banners.size()==4 && hall.barrels.size()==3 && hall.barrels.stream().allMatch(b->b.stacks==null),"bad room");
        // A world without a custodian has no reason to have the private archive at all.
        var owner=folder.resolve("custodian.seal");
        check(Files.exists(owner)==Files.exists(folder.resolve("hall.qmh")),"unpaired private archive");
        if(Files.exists(owner)) {
            check(Files.isRegularFile(owner,LinkOption.NOFOLLOW_LINKS) && Files.size(owner)<100,"owner binding");
            String[] fields=Files.readString(owner).strip().split(" ");
            check(fields.length==2 && fields[0].equals(g.world.getUID().toString()),"owner binding");
            custodian=UUID.fromString(fields[1]);
            readCollection();
        }
        if(Files.exists(folder.resolve("rain.exhibit"))) {
            // Only four original PNG fragments. No legacy archive or custodian role is needed.
            var raw=asset("rain.exhibit",DISPLAY,964158);
            Map<String,byte[]> parts=new HashMap<>();
            int offset=0, n=0;
            for(int size:new int[]{186510,154161,298755,324732}) {
                parts.put((n++)+".png",java.util.Arrays.copyOfRange(raw,offset,offset+size));
                offset+=size;
            }
            exhibitPrint=photo(parts);
            g.getLogger().info("GUILD west exhibit=rain tiles=4 personalOverride=true");
        }
        for(int i=0;i<4;i++) prints.add(PaperPrint.inlay(0,i));
        for(Frame f:hall.frames) {
            var face=switch(f.face) { case 5->BlockFace.EAST;case 2->BlockFace.NORTH;default->throw new IOException("frame direction"); };
            int map=f.item==null || f.item.map<0?-1:f.item.map-54;
            // Match illumination across all four quadrants. The archival frame record remains unchanged.
            mounts.add(new Mount(f.x,f.y,f.z,face,map>=0 || f.light,f.turn,f.item,map));
        }
        for(int panel=0;panel<3;panel++) for(int i=0;i<4;i++) {
            // Face north. A visitor looking south sees the higher X tile on their left.
            mounts.add(new Mount(-47+3*panel-i%2,77-i/2,11,BlockFace.NORTH,true,0,null,prints.size()));
            prints.add(PaperPrint.inlay(panel,i));
        }
    }
    private void readCollection() throws Exception {
        Map<String,byte[]> parts=new HashMap<>();
        try(var in=new ZipInputStream(new ByteArrayInputStream(asset("hall.qmh",HALL,2_000_000)))) {
            for(ZipEntry e;(e=in.getNextEntry())!=null;) {
                String key=e.getName();
                byte[] raw=in.readNBytes(1_000_000);
                check(raw.length<1_000_000 && parts.put(key,raw)==null,"unexpected plate");
            }
        }
        check(parts.size()==6 && parts.get("cartography.bin").length==16384,"incomplete hall");
        privateCopy=Ledger.JSON.fromJson(new String(parts.get("hall.json"),StandardCharsets.UTF_8),Hall.class);
        check(privateCopy.format==1 && privateCopy.owner.equals("萌萌") && privateCopy.frames.size()==7 && privateCopy.signs.size()==4 &&
            privateCopy.banners.size()==4 && privateCopy.barrels.size()==3,"wrong hall");
        cartography=parts.get("cartography.bin");
        heirloom=photo(parts);
    }
    private byte[][] photo(Map<String,byte[]> parts) throws Exception {
        var source=new BufferedImage(1536,1536,BufferedImage.TYPE_INT_RGB);
        var graphics=source.createGraphics();
        try {
            for(int i=0;i<4;i++) {
                var tile=ImageIO.read(new ByteArrayInputStream(parts.get(i+".png")));
                check(tile!=null && tile.getWidth()==768 && tile.getHeight()==768,"photograph damaged");
                graphics.drawImage(tile,(i%2)*768,(i/2)*768,null);
            }
        } finally { graphics.dispose(); }
        return PaperPrint.print(source,2,palette);
    }
    boolean owner(Player p) {
        return custodian!=null && p!=null && p.getUniqueId().equals(custodian) && g.playing(p);
    }
    private byte[] pixels(Player p,int index) {
        if(!Bukkit.isPrimaryThread() || index<0 || index>=4 || !g.playing(p) || !g.near(p,PORCH,32)) return null;
        if(g.studio!=null) {
            var plate=g.studio.wall(p);
            if(plate!=null) return plate.tiles()[index];
        }
        if(exhibitPrint!=null) return exhibitPrint[index];
        return owner(p)?heirloom[index]:null;
    }
    private void preflight(Blossom plan,boolean fresh) throws IOException {
        for(var it:hall.signs) check(g.world.getBlockAt(it.x,it.y,it.z).getState() instanceof Sign,"missing guild sign");
        for(var it:hall.banners) check(g.world.getBlockAt(it.x,it.y,it.z).getState() instanceof Banner,"missing guild banner");
        for(var it:hall.barrels) {
            var st=g.world.getBlockAt(it.x,it.y,it.z).getState();
            check(st instanceof Barrel,"missing guild storage");
            // The room's live inventory is never overwritten, nor read for the conservation album.
        }
        for(int index=0;index<mounts.size();index++) {
            Mount m=mounts.get(index);
            plan.keep(m.x,m.z);
            var spot=point(m);
            var box=g.world.getNearbyEntities(spot,.46,.46,.46,e->e instanceof Hanging);
            if(fresh) {
                check(box.isEmpty(),"unrelated hanging object at "+m.x+","+m.y+","+m.z);
                if(index<7) check(spot.getBlock().isEmpty(),"display obstruction");
            } else {
                check(box.size()==1 && box.iterator().next() instanceof ItemFrame,"exhibit unavailable at "+index);
                var f=(ItemFrame)box.iterator().next();
                check(bodies.get(index).equals(f.getUniqueId()) && Integer.valueOf(index).equals(slot(f)) &&
                    f.getFacing()==m.face && f.isFixed(),"display has changed "+index);
                if(m.tile>=0) check(f.getItem().getItemMeta() instanceof MapMeta mm && mm.hasMapView()
                    && Objects.equals(mm.getMapView(),maps.get(m.tile)),"display map changed");
            }
        }
    }
    private Location point(Mount m) { return new Location(g.world,m.x+.5,m.y+.5,m.z+.5); }
    private Integer slot(Entity e) { return e.getPersistentDataContainer().get(exhibit,PersistentDataType.INTEGER); }
    private void assign(int i) {
        Mount m=mounts.get(i);
        ItemStack art;
        if(m.tile>=0) {
            art=new ItemStack(Material.FILLED_MAP);
            var meta=(MapMeta)art.getItemMeta();
            meta.setMapView(maps.get(m.tile));
            art.setItemMeta(meta);
        } else if(m.relic!=null) {
            art=new ItemStack(Material.valueOf(m.relic.material.toUpperCase(Locale.ROOT)));
            var meta=art.getItemMeta();
            if(!m.relic.name.isEmpty()) meta.displayName(text(m.relic.name,ROSE));
            if(m.relic.glow) meta.setEnchantmentGlintOverride(true);
            art.setItemMeta(meta);
        } else art=new ItemStack(Material.AIR);
        java.util.function.Consumer<ItemFrame> setup=f->{
            f.setFixed(true);
            f.setFacingDirection(m.face,true);
            f.setPersistent(true);
            f.setInvulnerable(true);
            f.setItemDropChance(0);
            f.setItem(art,false);
            f.setRotation(org.bukkit.Rotation.values()[m.turn]);
            f.getPersistentDataContainer().set(exhibit,PersistentDataType.INTEGER,i);
        };
        var f=m.light?g.world.spawn(point(m),GlowItemFrame.class,false,setup):g.world.spawn(point(m),ItemFrame.class,false,setup);
        if(!f.isValid() || !f.isFixed() || f.getFacing()!=m.face) throw new IllegalStateException("frame refused "+i);
        bodies.add(f.getUniqueId());
    }
    private void ornaments() throws IOException {
        for(var row:hall.banners) {
            var b=(Banner)g.world.getBlockAt(row.x,row.y,row.z).getState();
            var flags=new ArrayList<Pattern>();
            for(var stripe:row.patterns) {
                var pattern=Registry.BANNER_PATTERN.get(NamespacedKey.minecraft(stripe.pattern));
                check(pattern!=null,"unsupported flag");
                flags.add(new Pattern(DyeColor.valueOf(stripe.color.toUpperCase(Locale.ROOT)),pattern));
            }
            b.setPatterns(flags);
            check(b.update(false,false),"banner conflict");
        }
        for(var row:hall.signs) {
            var sign=(Sign)g.world.getBlockAt(row.x,row.y,row.z).getState();
            for(Side side:Side.values()) {
                var face=sign.getSide(side);
                var body=side==Side.FRONT?row.front:row.back;
                face.setGlowingText(true);
                face.setColor(DyeColor.WHITE);
                for(int n=0;n<4;n++) face.line(n,text(body.get(n),n==0?GOLDEN:n==3?TEAL:IVORY));
            }
            sign.setWaxed(true);
            check(sign.update(false,false),"sign conflict");
        }
    }
    void enable() throws Exception {
        var plan=new Blossom(g);
        var receipt=folder.resolve("heritage.installed");
        var permit=folder.resolve("heritage.once");
        boolean fresh=!Files.exists(receipt);
        String binding=g.world.getUID()+" "+g.atlas.digest+" "+ROOM+" "+Blossom.HASH;
        int changed=0;
        try {
            byte[] raw=asset("garden.qgd",Blossom.HASH,480_000);
            plan.verifyBase();
            parse();
            if(fresh) {
                check(Files.isRegularFile(permit,LinkOption.NOFOLLOW_LINKS),"missing gallery permit");
                String key=Files.readString(permit).strip();
                check(binding.equals(key) || g.lab && key.equals("lab "+ROOM+" "+Blossom.HASH),"different world or gallery");
                plan.prepare(raw);
                preflight(plan,true);
                changed=plan.apply();
                ornaments();
                for(int i=0;i<prints.size();i++) maps.add(Bukkit.createMap(g.world));
            } else {
                check(!Files.exists(permit) && Files.size(receipt)<4096,"unexpected gallery permission");
                var saved=Ledger.JSON.fromJson(Files.readString(receipt),Receipt.class);
                check(saved.identity.equals(binding) && new HashSet<>(saved.maps).size()==prints.size()
                    && saved.maps.size()==prints.size() && saved.bodies.size()==mounts.size(),"wrong gallery record");
                bodies.addAll(saved.bodies);
                for(int id:saved.maps) {
                    MapView view=Bukkit.getMap(id);
                    check(view!=null && view.getWorld()==g.world,"missing photo tile "+id);
                    maps.add(view);
                }
                preflight(plan,false);
            }
            for(int i=0;i<maps.size();i++) {
                int index=i;
                var print=i<4?new PaperPrint(prints.get(i),p->pixels(p,index)):new PaperPrint(prints.get(i));
                print.bind(maps.get(i));
                brushes.add(print);
            }
            if(fresh) {
                for(int i=0;i<mounts.size();i++) assign(i);
                preflight(plan,false);
                var saved=new Receipt(binding,maps.stream().map(MapView::getId).toList(),bodies);
                g.world.save();
                Files.writeString(receipt,Ledger.JSON.toJson(saved)+"\n",StandardOpenOption.CREATE_NEW);
                Files.delete(permit);
            }
            g.frontier.registerEstate(g.world,"樱花庭院与艺术长廊",new int[]{-59,69,-34,-24,95,15},WALK);
            Bukkit.getPluginManager().registerEvents(this,g);
            Bukkit.getMessenger().registerOutgoingPluginChannel(g,CHANNEL);
            g.getLogger().info("HERITAGE ready=true old=7 gallery=12 flags=4 signs=4 pond=11 changed="+changed+" first="+fresh);
        } finally { plan.release(); }
    }
    @EventHandler(priority=EventPriority.HIGHEST) public void protect(HangingBreakEvent e) {
        if(slot(e.getEntity())!=null) e.setCancelled(true);
    }
    @EventHandler(priority=EventPriority.HIGHEST) public void protect(EntityDamageEvent e) {
        if(e.getEntity() instanceof ItemFrame f && slot(f)!=null) e.setCancelled(true);
    }
    @EventHandler(priority=EventPriority.HIGHEST) public void view(PlayerInteractEntityEvent e) {
        if(!(e.getRightClicked() instanceof ItemFrame f)) return;
        Integer n=slot(f);
        if(n==null) return;
        e.setCancelled(true);
        Player p=e.getPlayer();
        if(e.getHand()!=EquipmentSlot.HAND || !g.playing(p) || !bodies.get(n).equals(f.getUniqueId())
            || !f.isTrackedBy(p) || f.getLocation().distanceSquared(p.getEyeLocation())>36 || !p.hasLineOfSight(f)) return;
        g.desk.action(p,()->{ if(n<7) album(p); else wing(p,(n-7)/4); });
    }
    // This is only a manifest for tiles the visitor can already see. No incoming plugin channel.
    void caption(Player p,String label,List<MapView> offered) {
        if(!g.allowed(p) || !p.getListeningPluginChannels().contains(CHANNEL)) return;
        byte[] msg=Ledger.JSON.toJson(Map.of("edition",1,"caption",label,
            "maps",offered.stream().map(MapView::getId).toList(),"palette",palette)).getBytes(StandardCharsets.UTF_8);
        if(msg.length<=8192) p.sendPluginMessage(g,CHANNEL,msg);
    }
    boolean registered(MapView v) { return maps.contains(v); }
    void resend(Player p,int panel) {
        if(!g.playing(p) || panel<0 || panel>3) return;
        for(int i=0;i<4;i++) p.sendMap(maps.get(panel*4+i));
    }
    void hang(int index,byte[][] newWork) {
        if(index<0 || index>=3 || newWork!=null && newWork.length!=4) throw new IllegalArgumentException();
        for(int i=0;i<4;i++) {
            int tile=(index+1)*4+i;
            brushes.get(tile).change(newWork!=null?newWork[i]:prints.get(tile));
        }
        for(Player p:g.world.getPlayers()) if(g.playing(p) && g.near(p,WALK,40)) resend(p,index+1);
    }
    void album(Player p) {
        var page=g.desk.new Panel(p);
        var selected=g.studio==null?null:g.studio.wall(p);
        boolean archive=selected==null && (exhibitPrint!=null || owner(p));
        String label=archive?"雨夜里的公会":"我的相册";
        if(selected!=null) {
            var work=selected.work();
            page.badge(Material.FILLED_MAP,work.title(),"厅内西墙    ·    只给自己看");
            page.line("每个人看到的都是自己的照片。可以随时换一张，或把相片收好。");
            page.key("这张照片",q->g.studio.read(q,work.id(),0)).key("举起相片",q->g.studio.hold(q,work.id()));
            page.key(exhibitPrint!=null?"回到公会展照":owner(p)?"切回旧馆藏":"收起照片",q->g.studio.choose(q,0));
        } else if(archive) {
            page.badge(Material.FILLED_MAP,LABEL,exhibitPrint!=null?"雨夜里的公会    ·    萌萌的原展照":"旧城相册    ·    仅自己可见");
            if(exhibitPrint!=null) page.line("可以从自己的相册选一张替换，只有你看得到。");
            page.line("雨落在池塘里，睡莲边的灯还亮着。隔着竹叶，能看见那座粉色屋顶和一对樱花木门。");
        } else {
            page.badge(Material.FILLED_MAP,"我的相册","西墙只会映出你自己的照片。");
            page.line("相册里还没有照片。留一张喜欢的风景吧。");
        }
        page.line("厅内西墙  −46  75  −15    ·    从门口左转",TEAL);
        if(g.near(p,PORCH,10)) {
            resend(p,0);
            caption(p,selected==null?label:selected.work().title(),maps.subList(0,4));
        }
        if(g.studio!=null) page.key("留影手账",g.studio::home).key("全部照片",q->g.studio.shelf(q,0,true));
        page.key("看旧物",this::cabinet).key("去艺术长廊",q->wing(q,0)).back().open(label);
    }
    void cabinet(Player p) {
        var view=g.desk.new Panel(p);
        view.badge(Material.BARREL,"公会西墙    /    旧物","收藏柜仅本人可读。门外东侧另有四口共享箱。");
        for(Frame row:hall.frames) if(row.item!=null && !row.item.name.isBlank()) view.line(row.item.name,ROSE);
        if(owner(p) && g.near(p,PORCH,6))
            for(int i=0;i<privateCopy.barrels.size();i++) {
                int which=i;
                view.key("木桶 "+(i+1)+"  ·  查看原位清单",q->casePage(q,which,0));
            }
        view.key("我的相册",this::album).back().open("西墙旧物");
    }
    private void casePage(Player p,int which,int page) {
        if(!owner(p) || !g.near(p,PORCH,6)) return;
        var box=privateCopy.barrels.get(which);
        var panel=g.desk.new Panel(p);
        panel.line("原位封存    /    木桶 "+(which+1)+"    ·    只读",TEAL);
        for(var rel:box.stacks.stream().sorted(java.util.Comparator.comparingInt(Relic::slot)).skip(page*8L).limit(8).toList()) {
            var mat=Material.matchMaterial(rel.material);
            var label=rel.name.isBlank() && mat!=null?net.kyori.adventure.text.Component.translatable(mat.translationKey()):text(rel.name);
            panel.lines.add(text("◇ "+(rel.slot+1)+"   ",GOLDEN).append(label).append(text(" ×"+rel.amount,IVORY)));
            if(rel.pages!=null) panel.key("翻阅藏书",q->book(q,rel.pages,0));
        }
        if(page>0) panel.key("前一页",q->casePage(q,which,page-1));
        if(page*8+8<box.stacks.size()) panel.key("下一页",q->casePage(q,which,page+1));
        panel.key("合上",this::cabinet).open("旧公会藏品");
    }
    private void book(Player p,List<String> pages,int i) {
        if(!owner(p) || !g.near(p,PORCH,6)) return;
        var panel=g.desk.new Panel(p);
        panel.line(pages.get(i));
        if(i>0) panel.key("前一页",q->book(q,pages,i-1));
        if(i+1<pages.size()) panel.key("下一页",q->book(q,pages,i+1));
        panel.key("合上",this::cabinet).open("萌萌的藏书 · "+(i+1)+" / "+pages.size());
    }
    void wing(Player p,int n) {
        if(g.near(p,WALK,18)) resend(p,n+1);
        var view=g.desk.new Panel(p);
        view.badge(Material.PAINTING,"樱花庭院    /    第 "+(n+1)+" 展位","公会正门外    ·    沿池岸向南    −45  75  8");
        if(g.studio!=null) {
            var w=g.studio.exhibit(n);
            if(w!=null) {
                view.line("《"+w.title()+"》    ·    "+w.by(),ROSE);
                if(g.near(p,WALK,18)) caption(p,w.title(),maps.subList(4+n*4,8+n*4));
                view.key("查看展品",q->g.studio.read(q,w.id(),0));
            } else view.line("这里等候新的展品。只有主动同意展出的作品才会挂上来。",TEAL);
            view.key("翻阅展册",q->g.studio.publications(q,0)).key("留影手账",g.studio::home);
        }
        view.key("我的相册",this::album).back().open("艺术长廊");
        g.bearing(p,"艺术长廊",WALK);
    }
}
