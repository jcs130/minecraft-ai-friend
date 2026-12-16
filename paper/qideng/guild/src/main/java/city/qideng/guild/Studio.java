package city.qideng.guild;

import java.time.*;
import java.time.format.DateTimeFormatter;
import java.util.*;
import org.bukkit.*;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.event.*;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.inventory.EquipmentSlot;
import net.kyori.adventure.inventory.Book;
import static net.kyori.adventure.text.Component.text;
import static city.qideng.guild.AlbumStore.*;
import static city.qideng.guild.Desk.*;
import static city.qideng.guild.Ledger.check;

/** Private by default. A sitting and a public exhibition have separate consent and expiry. */
final class Studio implements Listener {
    private static final DateTimeFormatter DATE=DateTimeFormatter.ofPattern("MM月dd日 HH:mm").withZone(Ledger.CALENDAR);
    private final Guild g;
    private final AlbumStore db;
    private final Darkroom camera;
    private final Viewer viewer;
    record Plate(Work work,byte[][] tiles) {}
    private final Map<UUID,Optional<Plate>> walls=new HashMap<>();
    private final Work[] panels=new Work[3];
    private int turn;
    private record Request(Player photographer,Player guest,long expires) {}
    private final Map<UUID,Request> inbox=new HashMap<>();
    private final Map<UUID,Long> cooldown=new HashMap<>();
    private final Set<UUID> notified=new HashSet<>();
    private long nextRotate,revision;
    Studio(Guild guild) throws Exception {
        g=guild;
        db=new AlbumStore(g.getDataFolder().toPath().resolve("albums.sqlite"));
        try {
            viewer=new Viewer(g);
            camera=new Darkroom(g);
            Bukkit.getPluginManager().registerEvents(this,g);
            rotate();
            g.getLogger().info("STUDIO ready=true detailed="+camera.detailed()+" private=true");
        } catch(Exception|LinkageError ex) { db.close(); throw ex; }
    }
    private static String shortTitle(String s) { return city.qideng.ui.Desk.clip(s,95); }
    private static String date(long t) { return DATE.format(Instant.ofEpochMilli(t)); }
    private void refresh(UUID id) {
        if(id==null) return;
        walls.remove(id);
        Player p=Bukkit.getPlayer(id);
        if(p!=null && g.playing(p) && g.near(p,Heritage.PORCH,32)) g.gallery.resend(p,0);
    }
    Plate wall(Player p) {
        if(!g.playing(p)) return null;
        return walls.computeIfAbsent(p.getUniqueId(),id->{
            Work w=db.selected(id);
            return w==null?Optional.empty():Optional.of(new Plate(w,db.picture(id,w.id())));
        }).orElse(null);
    }
    void choose(Player p,long which) {
        db.display(p.getUniqueId(),which);
        refresh(p.getUniqueId());
        g.gallery.album(p);
    }
    Work exhibit(int index) { return index<0 || index>=3?null:panels[index]; }
    private void rotate() {
        var list=db.exhibits();
        int first=list.size()<=3?0:Math.floorMod(turn*3,list.size());
        for(int i=0;i<3;i++) {
            var next=i<list.size()?list.get((first+i)%list.size()):null;
            if(Objects.equals(next,panels[i])) continue;
            g.gallery.hang(i,next==null?null:db.exhibit(next.id()));
            panels[i]=next;
        }
        nextRotate=System.currentTimeMillis()+300_000;
    }
    private void revise(Work w) {
        refresh(w.author());
        refresh(w.guest());
        turn=0;
        rotate();
        viewer.verify(db);
    }
    void tick() {
        long now=System.currentTimeMillis();
        inbox.values().removeIf(r->r.expires<=now);
        cooldown.values().removeIf(t->t<=now);
        if(now>=nextRotate) { turn++; rotate(); }
        if(revision!=db.changes()) { revision=db.changes(); viewer.verify(db); }
        for(Player p:Bukkit.getOnlinePlayers()) if(g.allowed(p) && notified.add(p.getUniqueId())) {
            int n=db.approvals(p.getUniqueId());
            if(n>0) p.sendMessage(text("有 "+n+" 份合影展出邀约。打开行旅手册的「留影手账」查看。",GOLDEN));
        }
    }
    void leave(UUID id) {
        camera.leave(id);
        viewer.end(id);
        inbox.remove(id);
        inbox.values().removeIf(r->r.photographer.getUniqueId().equals(id));
        walls.remove(id);
        notified.remove(id);
    }
    void close() {
        camera.close();
        viewer.close();
        walls.clear();
        try { db.close(); } catch(java.sql.SQLException ex) { g.getLogger().severe("Album close failed"); }
    }
    boolean open(Player p,String key) {
        switch(key) {
            case "album" -> home(p);
            case "snapshot" -> shutter(p,false,null);
            case "selfie" -> shutter(p,true,null);
            case "together" -> cast(p);
            case "wall" -> g.gallery.album(p);
            case "note" -> create(p,Kind.NOTE);
            case "write" -> create(p,Kind.BOOK);
            case "exhibition" -> g.gallery.wing(p,0);
            default -> { return false; }
        }
        return true;
    }
    @EventHandler(priority=EventPriority.HIGH)
    public void glass(PlayerInteractEvent e) {
        if(e.getHand()!=EquipmentSlot.HAND || !e.getAction().isRightClick() || e.getClickedBlock()!=null ||
            !e.getPlayer().isSneaking() || !g.allowed(e.getPlayer()) || e.getMaterial()!=Material.SPYGLASS) return;
        e.setCancelled(true);
        g.desk.action(e.getPlayer(),()->shutter(e.getPlayer(),false,null));
    }
    void home(Player p) {
        viewer.end(p.getUniqueId());
        var page=g.desk.new Panel(p);
        var id=p.getUniqueId();
        int n=db.approvals(id);
        page.badge(Material.SPYGLASS,"旅途暗房    /    私人收藏","拍眼前的风景，或转过身让景色留在背后。");
        page.line("潜行使用望远镜也能拍照。路人不会入镜，合影由两人各存一份。",TEAL);
        var r=inbox.get(id);
        if(r!=null) page.key("合影邀请",r.photographer.getName(),ROSE,q->invite(q,r));
        if(n>0) page.key("展出邀约 · "+n,q->shelf(q,0,true));
        page.key("拍下眼前",q->shutter(q,false,null)).key("自拍",q->shutter(q,true,null)).key("邀请合影",this::cast);
        page.key("我的相册",g.gallery::album).key("全部作品",q->shelf(q,0,false)).key("艺术长廊",q->g.gallery.wing(q,0));
        page.key("写篇日记",q->create(q,Kind.NOTE)).key("写一本书",q->create(q,Kind.BOOK)).key("带来图画",this::importArt);
        page.back().key("行旅手册",q->q.performCommand("qidengcommons:menu")).compact("留影手账");
    }
    private void shutter(Player p,boolean self,Darkroom.Subject subject) {
        UUID who=p.getUniqueId();
        Player guest=subject!=null && subject.body() instanceof Player b?b:null;
        db.preflight(who);
        if(guest!=null) db.preflight(guest.getUniqueId());
        g.desk.close(who);
        viewer.end(who);
        if(guest!=null) viewer.end(guest.getUniqueId());
        String label=subject!=null?"并肩":self?"自拍":"沿途";
        String title=label+" · "+date(System.currentTimeMillis());
        camera.take(p,self,subject,roll->{
            var w=db.create(who,p.getName(),guest==null?null:guest.getUniqueId(),Kind.PHOTO,title,null,roll);
            refresh(w.author());
            refresh(w.guest());
            for(Player reader:guest==null?List.of(p):List.of(p,guest)) {
                reader.sendMessage(text("《"+title+"》已放入私人相册。打开留影手账即可翻看。",TEAL));
                reader.playSound(reader.getLocation(),Sound.ITEM_BOOK_PAGE_TURN,.6f,1.4f);
                if(!g.desk.windows.containsKey(reader.getUniqueId())) read(reader,w.id(),0);
            }
        });
    }
    private void cast(Player p) {
        var page=g.desk.new Panel(p);
        page.badge(Material.SPYGLASS,"身边的同伴","并肩站稳，彼此看得见，相距半格到三格半。邀请在 45 秒内有效。");
        for(var b:p.getWorld().getNearbyPlayers(p.getLocation(),3.6)) {
            var target=new Darkroom.Subject(b,"",0);
            if(page.buttons.size()<8 && camera.present(p,target)) page.key(b.getName(),q->request(q,b));
        }
        var names=new TreeMap<String,String>();
        for(var a:g.society.guildResidents()) names.put(a.id(),a.name());
        names.put("alia","阿莉娅");
        names.put("qiyue","祁岳");
        for(var e:names.entrySet()) {
            var a=g.society.present(p,e.getKey());
            if(a==null || !(Bukkit.getEntity(a.body()) instanceof LivingEntity body)) continue;
            var target=new Darkroom.Subject(body,e.getKey(),a.generation());
            if(page.buttons.size()<12 && camera.present(p,target)) page.key("和"+e.getValue(),q->shutter(q,true,target));
        }
        if(page.buttons.isEmpty()) page.line("附近没有合适的同伴。也可以邀请身边的公会居民。",ROSE);
        page.key("再找找",this::cast).key("留影手账",this::home).open("邀请合影");
    }
    private void request(Player p,Player target) {
        long now=System.currentTimeMillis();
        check(camera.present(p,new Darkroom.Subject(target,"",0)),"同伴已经走远了。");
        check(cooldown.getOrDefault(p.getUniqueId(),0L)<=now && !inbox.containsKey(target.getUniqueId())
            && inbox.values().stream().noneMatch(r->r.photographer==p),"先等刚才的邀约结束。");
        db.preflight(p.getUniqueId());
        camera.available(p);
        Request r=new Request(p,target,now+45_000);
        inbox.put(target.getUniqueId(),r);
        cooldown.put(p.getUniqueId(),now+25_000);
        target.sendMessage(text(p.getName()+" 邀请你合影。打开「留影手账」查看，或点这里。",GOLDEN)
            .clickEvent(net.kyori.adventure.text.event.ClickEvent.callback(a->{
                if(a==target && g.isEnabled()) Bukkit.getScheduler().runTask(g,()->g.desk.action(target,()->invite(target,r)));
            },net.kyori.adventure.text.event.ClickCallback.Options.builder().lifetime(Duration.ofSeconds(45)).uses(1).build())));
        p.sendMessage(text("邀请已发出，等对方同意再拍。",TEAL));
    }
    private void active(Player target,Request r) {
        check(r.guest==target && inbox.get(target.getUniqueId())==r && r.expires>System.currentTimeMillis()
            && camera.present(r.photographer,new Darkroom.Subject(target,"",0)),"邀请已经失效，请二人并肩站好再试。");
    }
    private void invite(Player target,Request r) {
        active(target,r);
        var page=g.desk.new Panel(target);
        page.badge(Material.SPYGLASS,"来自 "+r.photographer.getName(),"同意后就会按快门。双方会在各自的相册里看到合影。");
        page.line("任一方都可以删掉合影。要公开展出，双方还要另行同意。",ROSE);
        page.key("同意拍摄",q->{
            active(q,r);
            shutter(r.photographer,true,new Darkroom.Subject(q,"",0));
            inbox.remove(q.getUniqueId(),r);
        }).key("这次不拍",q->{
            inbox.remove(q.getUniqueId(),r);
            if(g.allowed(r.photographer)) r.photographer.sendMessage("对方这次不想合影。");
            home(q);
        }).open("合影邀请");
    }
    private static String visibility(Work w) {
        return w.published()?(w.site()?"官网及长廊":"长廊展出"):w.pending()?"等确认":w.guest()!=null?"两人可见":"仅自己";
    }
    void shelf(Player p,int index,boolean pictures) {
        list(p,index,pictures,false,null,0);
    }
    void publications(Player p,int index) {
        list(p,index,false,true,null,0);
    }
    private void list(Player p,int index,boolean photos,boolean open,Work volume,int section) {
        var page=g.desk.new Panel(p);
        var books=open?db.papers(index):db.mine(p.getUniqueId(),photos,index);
        String label=volume!=null?"选配图":open?"长廊展册":photos?"全部照片":"全部作品";
        page.badge(photos?Material.FILLED_MAP:Material.BOOK,label+"    /    第 "+(index+1)+" 页",
            open?"经作者同意展出的留影、日记和书。":volume!=null?"可选自己的单人作品。合影可以直接题字。":"最新的在前面，等待你确认的邀约置顶。");
        if(books.isEmpty()) page.line(open?"展柜还空着。旅途里的风景，等你带回来。":"从一次快门或一行字开始。",MUTED);
        for(int i=0;i<Math.min(6,books.size());i++) {
            var w=books.get(i);
            var subtitle=open?w.by():visibility(w);
            page.line((i+1)+"   ·   "+w.kind().label+"   "+shortTitle(w.title())+"    /    "+subtitle,w.pending()?ROSE:IVORY);
            String button=(i+1)+"  "+shortTitle(w.title());
            if(volume!=null && (w.guest()!=null || !w.author().equals(p.getUniqueId()))) continue;
            page.key(button,w.title()+"   "+date(w.created()),w.pending()?ROSE:TEAL,q->{
                if(volume==null) read(q,w.id(),0);
                else save(q,db.edit(q.getUniqueId(),volume,section,null,w.id()),section);
            });
        }
        if(index>0) page.key("上一页",q->list(q,index-1,photos,open,volume,section));
        if(books.size()>6) page.key("下一页",q->list(q,index+1,photos,open,volume,section));
        if(volume!=null) page.key("返回正文",q->read(q,volume.id(),section));
        else if(open) page.key("到长廊去",q->g.gallery.wing(q,0));
        else page.key("西墙相册",g.gallery::album);
        page.key("留影手账",this::home).open(label);
    }
    private void save(Player p,Work w,int section) {
        revise(w);
        read(p,w.id(),section);
    }
    private void create(Player p,Kind kind) {
        var panel=g.desk.new Panel(p);
        panel.line("只有你能读到。写好后可以配图，也可以一节一节续写。",TEAL);
        panel.field("title","题名    /    最多 28 字","",28,false);
        panel.field("words",kind==Kind.BOOK?"第一节":"今天想记住什么？","",360,true);
        panel.submit("存入手账",null,GOLDEN,(q,v)->{
            var w=db.create(q.getUniqueId(),q.getName(),null,kind,v.get("title"),v.get("words"),null);
            read(q,w.id(),0);
        }).key("放弃",this::home).open(kind==Kind.BOOK?"写一本书":"写篇日记");
    }
    private void edit(Player p,Work w,int index) {
        var page=g.desk.new Panel(p);
        boolean rename=index<0;
        String original=rename?w.title():index==w.pages().size()?"":w.pages().get(index).body();
        page.line("《"+w.title()+"》    /    仅保存到私人手账",TEAL);
        page.field("words",rename?"题名":w.kind().picture()?"给这张照片留句话":"第 "+(index+1)+" 节",original,rename?28:360,!rename);
        page.submit("保存",null,GOLDEN,(q,v)->{
            String body=AlbumStore.text(v.get("words"),rename?28:360,!rename);
            var id=q.getUniqueId();
            save(q,rename?db.rename(id,w,body):db.edit(id,w,index,body,null),Math.max(index,0));
        }).key("不改了",q->read(q,w.id(),Math.max(0,index-1))).open(rename?"修改题名":"手账 · 落笔");
    }
    void read(Player p,long id,int index) {
        var who=p.getUniqueId();
        Work w=db.get(who,id);
        int i=Math.clamp(index,0,Math.max(0,w.pages().size()-1));
        var page=g.desk.new Panel(p);
        boolean photo=w.kind().picture();
        Leaf part=w.pages().isEmpty()?new Leaf("",0):w.pages().get(i);
        long picture=photo?w.id():part.image();
        String caption=w.kind().label+"   ·   "+w.by()+"   /   "+visibility(w);
        page.badge(photo?Material.FILLED_MAP:Material.WRITTEN_BOOK,w.title(),caption);
        page.line(date(w.created())+(photo?"":"     第 "+(i+1)+" / "+w.pages().size()+" 节"),MUTED);
        if(!part.body().isBlank()) page.line(part.body());
        if(w.pending() && who.equals(w.guest())) page.line("合影的拍摄者邀请你一起展出。",ROSE);
        if(picture>0) page.key(photo?"举起相片":"看配图",q->hold(q,picture));
        if(i>0) page.key("上一节",q->read(q,id,i-1));
        if(i+1<w.pages().size()) page.key("下一节",q->read(q,id,i+1));
        if(!photo) page.key("捧书阅读",q->book(q,id,i));
        if(w.personal(who) && photo) page.key("设为西墙",q->choose(q,id));
        if(w.editable(who)) {
            page.key(photo?"照片题字":"编辑本节",q->edit(q,w,i)).key("改题名",q->edit(q,w,-1));
            if(!photo) {
                if(w.pages().size()<32) page.key("续写一节",q->edit(q,w,w.pages().size()));
                page.key("选择配图",q->list(q,0,true,false,w,i));
                if(picture>0) page.key("取下配图",q->save(q,db.edit(q.getUniqueId(),w,i,null,0L),i));
            }
            page.key("申请展出",q->consent(q,w,false));
        }
        if(w.personal(who)) {
            if(w.pending() && who.equals(w.guest())) page.key("审阅邀请",q->consent(q,w,false));
            if(w.published() || w.pending())
                page.key(w.published()?"立即撤展":who.equals(w.guest())?"拒绝展出":"取消邀约",
                    q->save(q,db.withdraw(q.getUniqueId(),w),i));
            else page.key("删除作品",q->remove(q,w));
            page.key("全部作品",q->shelf(q,0,false));
        }
        if(w.published()) page.key("长廊展册",q->publications(q,0));
        page.key("留影手账",this::home).compact(photo?(w.published()?"长廊留影":"私人留影"):w.kind()==Kind.BOOK?"书架 · 阅读":"旅途日记");
    }
    void hold(Player p,long id) {
        Work w=db.get(p.getUniqueId(),id);
        check(w.kind().picture(),"没有找到这幅图。");
        viewer.show(p,w,db.picture(p.getUniqueId(),id));
    }
    private void book(Player p,long id,int first) {
        Work w=db.get(p.getUniqueId(),id);
        check(!w.kind().picture() && first>=0 && first<w.pages().size(),"请重新打开书架。");
        var builder=Book.builder().title(text(w.title())).author(text(w.by()));
        int count=0;
        for(int i=first;i<w.pages().size();i++) {
            var leaf=w.pages().get(i);
            var lines=new ArrayList<String>();
            lines.add("第 "+(i+1)+" 节");
            if(leaf.image()!=0) lines.add("〔附图见手账〕");
            lines.add("");
            lines.addAll(city.qideng.ui.Desk.split(leaf.body(),103));
            int pages=(lines.size()+10)/11;
            if(count+pages>94 && count>0) {
                builder.addPage(text("下一卷\n\n从手账第 "+(i+1)+" 节\n继续读。"));
                break;
            }
            for(int j=0;j<lines.size();j+=11) {
                builder.addPage(text(String.join("\n",lines.subList(j,Math.min(j+11,lines.size())))));
                count++;
            }
        }
        p.openBook(builder.build());
    }
    private void consent(Player p,Work receipt,boolean online) {
        var w=db.get(p.getUniqueId(),receipt.id());
        boolean guest=p.getUniqueId().equals(w.guest());
        check(w.revision()==receipt.revision() && (guest?w.pending():w.editable(p.getUniqueId())),"请重新审阅作品。");
        var page=g.desk.new Panel(p);
        page.badge(Material.PAINTING,"《"+w.title()+"》","作者    "+w.by()+"     /     "+w.kind().label);
        boolean site=guest?w.site():online;
        if(site) page.line("面向互联网。游戏长廊和官网展册都会公开作品、题字、正文与作者游戏名。访客能看到和保存。",ROSE);
        else page.line("仅在游戏内。长廊会展示作品、题字、正文与作者游戏名。其他玩家能看到和保存。",TEAL);
        if(w.guest()!=null) page.line(guest?"你同意后才会公开。双方随时都能撤展。":"合影需要同伴再确认。邀约保留一天，过期仍为私人。",GOLDEN);
        page.line("可随时撤展，已经被另存的副本无法收回。请只展出有权公开的内容。");
        boolean request=!guest && w.guest()!=null;
        page.key(request?"发出展出邀约":site?"确认官网公开":"同意公开展出",q->{
            var result=guest?db.approve(q.getUniqueId(),w):db.publish(q.getUniqueId(),w,site);
            if(request) {
                Player b=Bukkit.getPlayer(w.guest());
                if(g.allowed(b)) b.sendMessage(text("一份合影展出邀约到了。请在「留影手账」中查看。",GOLDEN));
            }
            save(q,result,0);
        });
        if(!guest) page.key(site?"改为仅游戏内":"也想上官网",q->consent(q,w,!site));
        page.key("暂不公开",q->read(q,w.id(),0)).open(site?"官网展出确认":"展出确认");
    }
    private void remove(Player p,Work w) {
        var page=g.desk.new Panel(p);
        page.line("《"+w.title()+"》",GOLDEN);
        page.line(w.guest()!=null?"这会从双方相册中移除合影和题字。此操作无法撤销。":"删除这件作品的全部内容。这项操作无法撤销。",ROSE);
        page.key("保留",q->read(q,w.id(),0)).key("确认删除",q->{
            db.delete(q.getUniqueId(),w);
            revise(w);
            shelf(q,0,false);
        }).open("删除作品");
    }
    private void importArt(Player p) {
        var page=g.desk.new Panel(p);
        page.badge(Material.PAINTING,"带来一幅画","请把自己有权使用的 PNG 交给服主，说明对应的游戏账号。");
        page.line("确认归属后点「收取图画」，只放入自己的相册。图片按原比例装裱，不读取网址或客户端文件。",TEAL);
        page.key("收取图画",q->{
            UUID who=q.getUniqueId();
            db.preflight(who);
            camera.collect(q,(token,roll)->{
                var result=db.imported(who,q.getName(),token,roll);
                save(q,result,0);
            });
        }).key("留影手账",this::home).open("私人画夹");
    }
}
