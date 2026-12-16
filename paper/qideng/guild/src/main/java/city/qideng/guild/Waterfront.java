package city.qideng.guild;

import java.util.*;
import org.bukkit.*;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.inventory.EquipmentSlot;
import static net.kyori.adventure.text.Component.text;
import static city.qideng.guild.Ledger.*;
import static city.qideng.guild.Desk.*;
import static city.qideng.guild.Boatyard.*;
import static city.qideng.guild.Tide.*;

/** Public objectives with individual input, no ranks or party membership required. */
final class Waterfront extends StreetDisplay implements Listener {
    private final Reef reef;
    private TextDisplay harbour,west;
    private String headline="";
    private final Map<UUID,int[]> trails=new HashMap<>();
    private final Map<UUID,Long> hints=new HashMap<>();
    Waterfront(Guild g) {
        super(g,"qideng_coast");
        reef=new Reef(g);
        Bukkit.getPluginManager().registerEvents(this,g);
        g.world.setMetadata("qideng-tide",new org.bukkit.metadata.FixedMetadataValue(g,true));
    }
    private Harbor state() { return g.db.town().harbor; }
    private Page data(Player p) { return g.db.page(p.getUniqueId()); }
    private boolean atDesk(Player p) { return g.near(p,LANDING,11) || g.hall(p); }
    private boolean atLight(Player p,int i) {
        if(!g.near(p,BUOYS[i],4.3)) return false;
        var loc=g.location(BUOYS[i]);
        var eye=p.getEyeLocation();
        var stone=loc.getBlock();
        if(stone.getType()!=Material.LODESTONE || eye.distanceSquared(loc)>=25) return false;
        // Aim at the stone. The lantern mounted immediately above it is part of the same buoy.
        var ray=loc.clone().add(0,.55,0).subtract(eye).toVector();
        if(ray.lengthSquared()<.01) return false;
        var hit=g.world.rayTraceBlocks(eye,ray,ray.length()+.4,FluidCollisionMode.NEVER,false);
        return hit!=null && (stone.equals(hit.getHitBlock()) || stone.getRelative(0,1,0).equals(hit.getHitBlock())
            && (hit.getHitBlock().getType()==Material.LANTERN || hit.getHitBlock().getType()==Material.SOUL_LANTERN));
    }
    private boolean atGate(Player p) { return g.near(p,RETREAT,6); }
    boolean open(Player p,String key) {
        switch(key) {
            case "events" -> home(p);
            case "harbor" -> work(p);
            case "reef" -> hunt(p);
            default -> { return false; }
        }
        return true;
    }
    private String contact(Project project) {
        var r=g.market.residents.get(project.voice());
        return r!=null?r.name()+"   ·   "+r.job():"南岸工班";
    }
    boolean conversation(Player p,String id,String line) {
        boolean clerk=id.equals("alia");
        var h=state();
        if(!clerk && (h.done() || !id.equals(h.next().voice()))) return false;
        if(line.matches(".*(潮汐里|南岸|新聚落|共建|码头进度).*")) { work(p);return true; }
        if(line.matches(".*(雾礁|引潮门|野外首领|世界首领|讨伐).*")) { hunt(p);return true; }
        if(line.contains("世界任务")) { home(p);return true; }
        return false;
    }
    void home(Player p) {
        var h=state();
        var m=data(p).harbor;
        var page=g.desk.new Panel(p);
        page.badge(Material.HEART_OF_THE_SEA,"灯河以南    /    世界任务","大家共用同一座聚落和同一场潮汐。你的故事、物资和谢礼仍归你。");
        page.line("共建    ·    "+h.land(),GOLDEN);
        page.line("雾礁    ·    第 "+h.round+" 潮    "+h.hunt(),TEAL);
        int completed=Integer.bitCount(m.landRewards(h)),wins=m.owed(h);
        page.line("我的记录    工程 "+Integer.bitCount(m.credit)+" 期    ·    待领 "+(completed+wins)+" 份",MUTED);
        page.key("共建潮汐里",this::work).key("雾礁讨伐",this::hunt);
        if(completed+wins>0) page.key("领取谢礼",q->{
            g.db.update(q.getUniqueId(),"community return",Tide::claim);
            q.sendMessage(text("谢礼已存入个人箱。",GOLDEN));
            home(q);
        });
        if(g.near(p,LANDING,11)) page.key("乘船回公会",q->boat(q,false));
        else if(g.station(p)) page.key("搭船去南岸",q->boat(q,true));
        else page.key("指向南岸",q->route(q,LANDING));
        if(h.built>=2 && g.near(p,new int[]{-32,64,124},15)) page.key("南岸渡市",this::stall);
        page.key("个人箱",q->g.desk.pocket(q,0)).back().compact("世界任务");
    }
    void work(Player p) {
        var page=g.desk.new Panel(p);
        var h=state();
        var u=data(p);
        String stage=h.done()?"潮汐里已落成":h.next().title();
        page.badge(Material.SPRUCE_BOAT,"南岸    /    "+stage,"已建 "+h.built+" / "+FINAL+"    ·    今日已交 "+daily(u,today())+" / "+LIMIT+" 份");
        if(h.done()) {
            page.line("顺着灯路往南，左边是"+(h.vermilion()?"赤瓦":"青瓦")+"渡市，右边的船工客栈里还有空位。",GOLDEN);
            page.line("向南到白帆灯塔，东边的樱汀茶庭可以看潮。市集每天备有新货。",TEAL);
        } else {
            Project next=h.next();
            int n=h.built+1;
            page.line(contact(next)+"    “"+next.reason()+"”",TEAL);
            for(var lot:next.needs()) {
                int supplied=h.stores.getOrDefault(lot.kind(),0);
                String label=g.vault.label(lot.kind());
                page.line(label+" × "+lot.count()+" / 份     "+supplied+" / "+lot.cases()+" 份",supplied==lot.cases()?MUTED:IVORY);
                if(atDesk(p) && supplied<lot.cases() && h.building==-1 && !g.quay.held() && daily(u,today())<LIMIT)
                    page.key("交"+label,q->review(q,n,lot));
            }
            if(g.quay.held()) page.line("工位需要检查，已交的物资仍在账上，暂时停收。",ROSE);
            else if(h.building>0) page.line("工人已进场。请为搭建中的平台让路。",GOLDEN);
            else if(h.nextBuild>today()) page.line("可提前备料，下一次开工在明晨五点以后。",GOLDEN);
            else if(h.funded()) page.line("物资已齐，等工位空出来就动工。",GOLDEN);
            else page.line("在西街公会或南岸码头交付。每人每天至多五份。",MUTED);
        }
        if(h.built<2 && h.building!=2 && !u.harbor.voted) page.key("选瓦色",this::palette);
        if(h.built>=2) page.key("逛渡市",this::stall);
        if(g.hall(p)) page.key("搭船去南岸",q->boat(q,true));
        if(!g.near(p,LANDING,10)) page.key("指向南岸",q->route(q,LANDING));
        page.key("查看工程簿",this::history).key("世界任务",this::home).compact("共建潮汐里");
    }
    private void history(Player p) {
        var page=g.desk.new Panel(p);
        var h=state();
        page.line("每期落成，参与者可领取 7 声望、5 绿宝石和 1 灯笼。",TEAL);
        for(int i=1;i<=PLANS.size();i++) {
            var lot=PLANS.get(i-1);
            page.line(i+"    "+lot.title()+"    ·    "+(i<=h.built?"落成":i==h.built+1?"筹备":"待建")+
                "    ·    我交了 "+data(p).harbor.gifts.getOrDefault(i,0)+" 份",i<=h.built?GOLDEN:IVORY);
        }
        page.line("渡市选色    赤瓦 "+h.red+"    青瓦 "+h.blue+"    同票取青瓦",MUTED);
        page.key("回工地",this::work).key("世界任务",this::home).open("共建工程簿");
    }
    private void palette(Player p) {
        var b=g.desk.new Panel(p);
        b.line("给渡市选屋顶和棚布的颜色。每人一票，渡市开工时定色。同票用青瓦。");
        b.line("赤瓦 "+state().red+"    /    青瓦 "+state().blue,GOLDEN);
        for(boolean red:new boolean[]{true,false}) b.key(red?"投赤瓦":"投青瓦",q->{
            g.db.update(q.getUniqueId(),"market roof",(u,c)->Tide.vote(u,c,red));
            history(q);
        });
        b.key("先不投",this::work).open("共建 · 渡市瓦色");
    }
    private void review(Player p,int n,Lot lot) {
        check(atDesk(p),"请在西街公会或南岸码头交付。");
        var h=state();
        var u=data(p);
        int cap=remaining(u,h,n,lot,today());
        var page=g.desk.new Panel(p);
        var mat=Material.valueOf(lot.kind());
        String title=g.vault.label(lot.kind());
        int box=u.count(lot.kind()),pack=Vault.plain(p,mat);
        page.badge(mat,"第 "+n+" 期    /    "+h.next().title(),title+" × "+lot.count()+" 为一份");
        page.line("个人箱 "+box+"    背包素品 "+pack+"    可交 "+Math.min(cap,(box+pack)/lot.count())+" 份",TEAL);
        page.line("先取个人箱，再用背包补齐。确认后归入公共工程，无法退回。",ROSE);
        for(int count=1;count<=Math.min(cap,(box+pack)/lot.count());count++) {
            int qty=count;
            int total=qty*lot.count();
            page.key("交 "+qty+" 份 · "+total,q->{
                check(atDesk(q) && !g.quay.held(),"请先回到正在收货的柜台。");
                check(qty<=remaining(data(q),state(),n,lot,today()),"已有其他人补货，重新看一眼。");
                g.vault.deposit(q,lot.kind(),total);
                g.db.update(q.getUniqueId(),"harbor supplies",(a,c)->donate(a,c,n,lot,qty,today()));
                q.sendMessage(text("南岸收据    "+title+" × "+total+"    已交 "+qty+" 份",TEAL));
                work(q);
            });
        }
        page.key("返回工单",this::work).open("共建交付");
    }
    static final int[] SHOPS={-32,64,124};
    private record Stock(int required,String item,int price,int amount) {}
    private static final List<Stock> PRODUCE=List.of(new Stock(2,"COD",1,3),new Stock(3,"BREAD",2,3),
        new Stock(4,"LANTERN",1,1),new Stock(5,"SUGAR_CANE",1,4));
    private void stall(Player p) {
        var page=g.desk.new Panel(p);
        var h=state();
        boolean here=g.near(p,SHOPS,13);
        page.badge(Material.FISHING_ROD,"潮色渡市    /    南岸东侧","共用城中现货。每种每天一份，付绿宝石，货物送到个人箱。");
        for(var offer:PRODUCE) if(h.built>=offer.required) {
            String title=g.vault.label(offer.item);
            int stock=g.db.town().stock(offer.item);
            String key="quay:"+offer.item;
            boolean used=data(p).day==today() && data(p).daily.containsKey(key);
            page.line(title+" × "+offer.amount+"    "+offer.price+" 绿宝石    库存 "+stock+(used?"    已买":""),TEAL);
            if(here && !used && offer.amount<=stock) page.key("选"+title,q->{
                var b=g.desk.new Panel(q);
                b.line(title+" × "+offer.amount+"    ·    付 "+offer.price+" 绿宝石");
                b.line("先取个人箱，再由背包补齐。货物存入个人箱。",TEAL);
                b.key("确认购买",r->{
                    check(g.near(r,SHOPS,13) && state().built>=offer.required,"先回到渡市。");
                    check(g.db.town().stock(offer.item)>=offer.amount &&
                        (data(r).day!=today() || !data(r).daily.containsKey(key)),"货单有变化，重新翻看。");
                    g.vault.deposit(r,"EMERALD",offer.price);
                    g.db.update(r.getUniqueId(),"harbor market",(u,c)->{
                        check(!u.daily.containsKey(key) && c.stock(offer.item)>=offer.amount,"货已售完。");
                        c.put(offer.item,-offer.amount);u.take("EMERALD",offer.price);
                        u.give(offer.item,offer.amount);u.daily.put(key,1);
                        ++c.sales;u.spending+=offer.price;
                        u.log("渡市 · "+title+" × "+offer.amount);
                        Council.contribute(u,c,"tide",1,"convoy");
                    });
                    stall(r);
                }).key("暂不购买",this::stall).open("渡市购买");
            });
        }
        if(!here) page.key("指向渡市",q->route(q,SHOPS));
        page.key("个人箱",q->g.desk.pocket(q,0)).key("世界任务",this::home).open("潮色渡市");
    }
    private void boat(Player p,boolean out) {
        var id=p.getUniqueId();
        check(g.playing(p) && g.runs.of(p)==null && (out?g.station(p):g.near(p,LANDING,11)),"请先到公会或码头候船。");
        check(!reef.inside(p) && !p.isInsideVehicle() && g.travel.getOrDefault(id,0L)<=System.currentTimeMillis()
            && g.transit.add(id),"请稍等，或先退出队伍。");
        var to=g.location(out?LANDING:Expeditions.HALL);
        var from=p.getLocation();
        p.sendMessage(text("船要开了，请留在原地。",GOLDEN));
        g.world.getChunkAtAsync(to,false).whenComplete((chunk,err)->{
            if(!g.isEnabled()) return;
            Bukkit.getScheduler().runTask(g,()->{
                if(!g.transit.remove(id) || !g.playing(p) || g.runs.of(p)!=null || reef.inside(p)) return;
                if(err!=null || chunk==null || from.distanceSquared(p.getLocation())>9 || !g.safe(to,2) || !g.transfer(p,to)) {
                    p.sendMessage("没有找到合适的落脚点。请回候船处重试。");return;
                }
                trails.remove(id);
                g.travel.put(id,System.currentTimeMillis()+3000L);
                p.sendMessage(text(out?"到了潮汐里。右边是雾礁，正前方通往共建工地。点身后的钟查看世界任务。":"已到公会西街。",TEAL));
            });
        });
    }
    private void route(Player p,int[] at) {
        check(g.playing(p),"回到主世界后再来找路。");
        trails.put(p.getUniqueId(),at);
        guide(p,at);
    }
    private void guide(Player p,int[] at) {
        String label=at==LANDING?"潮汐里":at==SHOPS?"潮色渡市":at==RETREAT?"引潮门":"校准航灯";
        g.bearing(p,label,at);
        if(g.near(p,at,3)) {
            trails.remove(p.getUniqueId());
            p.sendMessage(text(label+"到了。"+(label.equals("校准航灯")?"右键灯下的磁石。":"打开行旅手册的「世界任务」继续。"),TEAL));
        }
    }
    void hunt(Player p) {
        int round=state().round;
        var h=state();
        var page=g.desk.new Panel(p);
        page.badge(Material.PRISMARINE_SHARD,"雾礁    /    第 "+round+" 潮",h.hunt());
        if(h.quiet()) {
            page.line("这一潮已经结束。守灯、送粮、照料同伴或当面迎击都算参与。回世界任务领取谢礼。",GOLDEN);
        } else if(!h.prepared()) {
            page.line("从南岸码头向西，校好三盏航灯，再给守渡人送些干粮。",TEAL);
            for(int i=0;i<BUOYS.length;i++) {
                int[] point=BUOYS[i];
                int index=i;
                if((h.buoys & 1<<i)==0) {
                    if(atLight(p,i)) page.key("校准航灯 "+(i+1),q->light(q,round,index));
                    else page.key("找航灯 "+(i+1),Guild.xyz(point),TEAL,q->route(q,point));
                }
            }
            if(h.rations<h.rationNeed()) {
                if(atDesk(p)) page.key("送干粮",q->grain(q,round));
                else page.line("干粮在公会或南岸码头交付，每份 3 面包。",MUTED);
            }
        } else {
            page.line("走到西边的引潮门，主动加入再登台。蓝色波纹出现时，看提示移步避开。",TEAL);
            page.line("同伴受伤时，靠近他，使用本页的「照料同伴」。阵亡或离开会自动退队，进度保留。",IVORY);
            if(reef.inside(p)) {
                page.key("照料同伴",reef::aid).key("离开队伍",q->reef.quit(q,true));
            } else if(atGate(p) || g.near(p,RING,10))
                page.key("加入守潮",q->reef.join(q,round));
            else page.key("指向引潮门",q->route(q,RETREAT));
            page.line("这是生存世界的真实遭遇，可能受伤或阵亡。未加入的路人不受潮汐影响。",ROSE);
        }
        var m=data(p).harbor;
        if(m.sailed==round && m.points>0) page.line("我    校灯 "+m.beacons+"    有效伤害 "+m.damage+"    照料 "+m.restores,GOLDEN);
        if(g.station(p)) page.key("搭船去南岸",q->boat(q,true));
        else if(!g.near(p,LANDING,38)) page.key("指向南岸",q->route(q,LANDING));
        page.key("世界任务",this::home).compact("雾礁讨伐");
    }
    private void grain(Player p,int round) {
        var page=g.desk.new Panel(p);
        page.line("交给守渡人 3 面包。先取个人箱，再由背包补齐。");
        page.line("退潮后就能领到守潮谢礼，不必上阵。",TEAL);
        page.key("交 3 面包",q->{
            var h=state();
            Tide.present(h,round);
            check(atDesk(q) && h.rations<h.rationNeed(),"干粮已齐，或已离开柜台。");
            g.vault.deposit(q,"BREAD",3);
            g.db.update(q.getUniqueId(),"reef supply",(u,c)->supplies(u,c,round));
            hunt(q);
        }).key("先不交",this::hunt).open("雾礁补给");
    }
    private void light(Player p,int round,int i) {
        check(atLight(p,i),"靠近这盏航灯，看着磁石再试。");
        g.db.update(p.getUniqueId(),"harbor light",(u,c)->mark(u,c,round,i));
        g.world.spawnParticle(Particle.END_ROD,g.location(BUOYS[i]).add(0,1,0),16,.2,.55,.2,.02);
        p.playSound(p.getLocation(),Sound.BLOCK_AMETHYST_BLOCK_CHIME,.8f,1.3f);
        hunt(p);
    }
    @EventHandler(priority=EventPriority.HIGH)
    public void bell(PlayerInteractEvent e) {
        if(e.getHand()!=EquipmentSlot.HAND || !e.getAction().isRightClick() || !g.playing(e.getPlayer())) return;
        var b=e.getClickedBlock();
        if(b==null) return;
        Player p=e.getPlayer();
        if(b.getX()==DESK && b.getZ()==107 && (b.getY()==64 || b.getY()==65)) {
            e.setCancelled(true);
            if(g.near(p,LANDING,12)) g.desk.action(p,()->home(p));
        } else if(b.getType()==Material.LODESTONE || b.getType()==Material.LANTERN || b.getType()==Material.SOUL_LANTERN) {
            for(int i=0;i<3;i++) if(b.getX()==BUOYS[i][0] && b.getZ()==BUOYS[i][2] && (b.getY()==64 || b.getY()==65)) {
                e.setCancelled(true);
                int which=i;
                g.desk.action(p,()->{
                    if((state().buoys & 1<<which)==0) light(p,state().round,which); else hunt(p);
                });
                break;
            }
        } else if(b.getX()==-34 && b.getY()==64 && (b.getZ()==119 || b.getZ()==128) && state().built>=2) {
            e.setCancelled(true);
            if(g.near(p,SHOPS,10)) g.desk.action(p,()->stall(p));
        }
    }
    private TextDisplay notice(double x,double y,double z,float yaw) {
        var d=sign(x,y,z,yaw,.73f,0xc0102330);
        d.setBillboard(Display.Billboard.CENTER);
        return d;
    }
    private void clear() {
        for(var d:pieces) d.remove();
        pieces.clear();harbour=null;west=null;headline="";
    }
    private void signs() {
        boolean near=false;
        for(var p:g.world.getPlayers()) if(g.playing(p) && g.near(p,LANDING,57)) { near=true;break; }
        if(!near) { if(!pieces.isEmpty()) clear();return; }
        if(harbour!=null && !harbour.isValid() || west!=null && !west.isValid()) clear();
        if(harbour==null && g.world.isChunkLoaded(-44>>4,107>>4)) {
            harbour=notice(-43.5,66.1,107.5,0);
            headline="";
        }
        if(west==null && g.world.isChunkLoaded(-70>>4,110>>4)) {
            west=notice(-69.5,66.6,110.5,180);
            headline="";
        }
        var h=state();
        String title=h.land()+" "+h.hunt();
        if(!title.equals(headline)) {
            if(harbour!=null) harbour.text(text("◇  潮 汐 里    ·    点钟\n"+h.land(),GOLDEN));
            if(west!=null) west.text(text("引 潮 门    /    雾礁\n"+h.hunt(),TEAL));
            headline=title;
        }
    }
    void tick() {
        var h=state();
        if(h.quiet() && today()>=h.dawn)
            g.db.apply(null,"reef:turn:"+h.round,"next tide",(u,c)->Tide.next(c,today()));
        signs();
        for(var p:g.world.getPlayers()) if(g.allowed(p) && !reef.inside(p)) {
            int[] dest=trails.get(p.getUniqueId());
            if(dest!=null) guide(p,dest);
            else if(atGate(p) && hints.getOrDefault(p.getUniqueId(),0L)<=System.currentTimeMillis()) {
                p.sendActionBar(text("雾礁    ·    打开世界任务或说“雾礁讨伐”",TEAL));
                hints.put(p.getUniqueId(),System.currentTimeMillis()+25_000);
            }
        }
    }
    void leave(UUID id) { trails.remove(id); hints.remove(id); reef.leave(id); }
    void close() { g.world.removeMetadata("qideng-tide",g);clear();reef.close(); }
}
