package city.qideng.guild;

import static city.qideng.guild.Ledger.*;
import static city.qideng.guild.Desk.*;
import static city.qideng.guild.Council.*;
import city.qideng.society.GuildDoor.*;
import java.util.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import org.bukkit.*;
import org.bukkit.block.Chest;
import org.bukkit.entity.Player;
import org.bukkit.event.*;
import org.bukkit.event.inventory.InventoryCloseEvent;
import org.bukkit.inventory.ItemStack;

/** Read only designated public chests. Private orders and staff production are backed by the guild ledger. */
final class Market implements Listener {
    final Guild g;
    final Council policy;
    final Map<String,Resident> residents=new LinkedHashMap<>();
    private final Map<String,String> wishes=new HashMap<>();
    List<String> spotlight=List.of();
    private long nextPoll;
    private boolean dirty=true;
    Market(Guild g) throws IOException {
        this.g=g;
        var trades=new ArrayList<Craft>();
        try(var stream=Objects.requireNonNull(g.getResource("trades.tsv"))) {
            for(String s:new String(stream.readAllBytes(),StandardCharsets.UTF_8).split("\\R")) {
                if(s.isBlank() || s.startsWith("#")) continue;
                String[] f=s.split("\\|",-1);
                if(f.length!=10) throw new IOException("trade row");
                var a=new Craft(f[0],f[1],f[2],Integer.parseInt(f[3]),f[4],Integer.parseInt(f[5]),
                    Integer.parseInt(f[6]),Integer.parseInt(f[7]),f[8],f[9]);
                for(String k:List.of(a.raw(),a.item())) if(!Material.valueOf(k).isItem() ||
                    g.vault.label(k).equals(k) || k.equals("EMERALD")) throw new IOException("bad merchandise "+k);
                trades.add(a);
            }
        }
        if(trades.size()!=40) throw new IOException("missing careers");
        policy=new Council(trades,g.routes.board().stream().map(s->new Council.Short(s.id(),s.title(),s.kind().name(),
            s.threshold(),s.count(),s.fame(),s.coins())).toList(),g.routes.sites().stream().skip(1).map(Expeditions.Site::id).toList());
        readWishes();
        if(residents.size()<34 || !policy.crafts.keySet().containsAll(residents.keySet())) throw new IOException("resident register mismatch");
        refresh();
        Bukkit.getPluginManager().registerEvents(this,g);
    }
    private void readWishes() {
        residents.clear(); wishes.clear();
        for(var x:g.society.guildResidents()) {
            residents.put(x.id(),x); wishes.put(x.id(),x.wish());
        }
    }
    @EventHandler public void close(InventoryCloseEvent e) {
        var l=e.getInventory().getLocation();
        if(l!=null && l.getWorld()==g.world && l.getBlockX()>=-29 && l.getBlockX()<=-26
                && l.getBlockZ()>=-21 && l.getBlockZ()<=-10) dirty=true;
    }
    private Map<String,Integer> publicGoods() {
        Map<String,Integer> counts=new TreeMap<>();
        if(!g.world.isChunkLoaded(-2,-2) || !g.world.isChunkLoaded(-2,-1)) return null;
        for(int z:new int[]{-20,-17,-14,-11}) for(int x:new int[]{-28,-27}) {
            var block=g.world.getBlockAt(x,75,z);
            if(!g.isPublic(block) || !(block.getState(false) instanceof Chest chest)) return null;
            for(ItemStack stack:chest.getBlockInventory().getContents()) if(!Vault.empty(stack)) {
                String kind=stack.getType().name();
                if(stack.hasItemMeta() || policy.supplies.stream().noneMatch(a->a.item().equals(kind))) continue;
                counts.merge(kind,stack.getAmount(),Integer::sum);
            }
        }
        return counts;
    }
    private void refresh() {
        long day=today();
        boolean dawn=day>g.db.town().day;
        boolean rain=g.world.hasStorm();
        var boxes=publicGoods();
        if(dawn) readWishes();
        if(dawn || boxes!=null && !boxes.equals(g.db.town().publicGoods)) {
            g.db.update(null,dawn?"dawn":"hall-stock",(u,c)->{
                if(boxes!=null) c.publicGoods=boxes;
                if(dawn) policy.dawn(c,day,rain,wishes);
            });
            if(dawn) g.getLogger().info("COUNCIL season="+g.db.town().season+" cause="+g.db.town().situation+
                " residents="+residents.size()+" orders="+g.db.town().offers.size());
        }
        if(dawn || spotlight.isEmpty()) {
            // Rotation is independent of login order. All viewers reuse one daily roster.
            var districts=new LinkedHashMap<String,List<String>>();
            for(var r:residents.values())
                districts.computeIfAbsent(r.district(),k->new ArrayList<>()).add(r.id());
            spotlight=districts.values().stream().map(ids->ids.get(Math.floorMod(day,ids.size()))).toList();
        }
        dirty=false;
        nextPoll=System.currentTimeMillis()+30_000;
    }
    void tick() {
        if(g.db.town().day<today() || dirty || System.currentTimeMillis()>nextPoll) refresh();
    }
    String who(String id) {
        var r=residents.get(id);
        if(r!=null) return r.name();
        return id.equals("alia")?"阿莉娅":id.equals("qiyue")?"祁岳":"行会";
    }
    String where(String id) {
        var r=residents.get(id);
        if(r!=null) return r.district()+" · "+r.place();
        return id.equals("alia")?"公会西街 · -44 75 -12":"试炼平台 · -40 91 -68";
    }
    String label(Order o) {
        return (sale(o)?"购买 ":"交付 ")+g.vault.label(o.kind())+" ×"+o.count();
    }
    String brief(Town c) {
        return "第 "+c.season+" 期  ·  "+title(c.situation)+"    "+c.progress+" / "+c.need;
    }
    List<Order> local(Town c,String id) {
        return c.offers.values().stream().filter(o->o.issuer().equals(id) && policy.needBatch(c,o)).toList();
    }
    void orderButton(Desk.Panel b,Order o,Page u,Town c) {
        int n=room(c,u,o);
        String left=n>0?"余 "+n:sale(o) && c.reserves.getOrDefault(o.issuer(),0)<o.count()?"缺货":"已满";
        b.key(label(o)+"  "+(sale(o)?"−":"+")+o.coins(),o.title()+" · 绿宝石 "+o.coins()+" · "+left,
            n==0?MUTED:sale(o)?IVORY:TEAL,q->quote(q,o));
    }
    private void revisit(Player p,Order previous) {
        refresh();
        Order current=g.db.town().offers.get(previous.key());
        if(current==null) { g.desk.home(p); return; }
        quote(p,current);
    }
    void quote(Player p,Order o) {
        refresh();
        Town c=g.db.town();
        Page u=g.db.page(p.getUniqueId());
        var current=c.offers.get(o.key());
        check(o.equals(current),"价格已变，请翻开今天的货单。");
        var b=g.desk.new Panel(p);
        var sender=o.issuer();
        var proof=g.society.present(p,sender);
        var near=common(o)?g.hall(p):proof!=null;
        int left=room(c,u,o);
        b.badge(Material.valueOf(o.kind()),o.title()+"  ·  "+who(sender),label(o)+
            (sale(o)?"    支出 ":"    收入 ")+o.coins()+" 绿宝石");
        b.line(o.reason());
        if(common(o)) b.line("公会仓 "+c.stock(o.kind())+"   公共箱 "+c.publicGoods.getOrDefault(o.kind(),0)+
            "   还缺 "+policy.shortage(c,o),TEAL);
        else b.line(sale(o)?"店内现货 "+c.reserves.getOrDefault(sender,0)+" 份":"这批完成可获 "+o.fame()+" 点公会声望",TEAL);
        String need=sale(o)?"EMERALD":o.kind();
        int n=sale(o)?o.coins():o.count();
        int owned=u.count(need),held=Vault.plain(p,Material.valueOf(need));
        b.line("先用个人箱 "+Math.min(owned,n)+"，再从背包收 "+Math.max(0,n-owned)+" "+g.vault.label(need)+
            "。所得放入个人箱。",MUTED);
        if(!near) {
            b.line(where(sender),GOLDEN);
            b.key("带我认路",q->g.guide(q,sender)).key("当面再核价",q->revisit(q,o));
        }
        else if(!policy.needBatch(c,o) || left==0) b.line(sale(o)?"暂时无货或今日已购足。":"这批已收齐，明晨再来。",MUTED);
        else if(owned+held<n) b.line("还差 "+(n-owned-held)+" "+g.vault.label(need)+"。",ROSE);
        else {
            long day=c.day;
            b.key(sale(o)?"确认购买":"确认交付",null,TEAL,q->exchange(q,o,day,proof));
        }
        b.key("返回货单",q->g.reception.open(q,sender)).back().open("当面核对  /  "+who(sender));
    }
    private void exchange(Player p,Order o,long day,Presence proof) {
        refresh();
        if(common(o) ? !g.hall(p) : proof==null || !proof.equals(g.society.present(p,o.issuer()))) {
            String hint=common(o)?"请到公会柜台或物资廊交付。":"请当面找"+who(o.issuer())+"，"+where(o.issuer())+"。";
            p.sendMessage("尚未成交，物品未扣。"+hint);
            revisit(p,o);
            return;
        }
        UUID id=p.getUniqueId();
        policy.validate(g.db.town(),g.db.page(id),o,day);
        check(day==today(),"刚换日，稍后重新问价。");
        String input=sale(o)?"EMERALD":o.kind();
        g.vault.deposit(p,input,sale(o)?o.coins():o.count());
        int rank=g.db.page(id).grade;
        g.db.update(id,"market:"+o.key(),(u,c)->{
            policy.exchange(u,c,o,day);
            if(!sale(o)) g.charter.record(u,"inventory_basic");
            u.log(who(o.issuer())+" · "+label(o)+"  "+(sale(o)?"−":"+")+o.coins()+" 绿宝石");
            g.traded(u,c,o);
        });
        p.sendMessage(net.kyori.adventure.text.Component.text("成交 · "+label(o)+" · 物资已存入个人箱。",TEAL));
        if(g.db.page(id).grade>rank) p.sendMessage("阿莉娅为你换上了"+Charter.grade(g.db.page(id).grade)+"会章。");
        g.changed(p);
        g.lanterns.changed(p);
        var b=g.desk.new Panel(p);
        String outcome=sale(o)?g.vault.label(o.kind())+" ×"+o.count():o.coins()+" 绿宝石  ·  声望 +"+o.fame();
        String prize=sale(o)?o.kind():"EMERALD";
        b.badge(Material.valueOf(prize),"已存入个人箱",outcome);
        var craft=policy.crafts.get(o.issuer());
        if(!sale(o) && craft!=null) b.line("店内现有 "+g.vault.label(craft.item())+" ×"+g.db.town().reserves.getOrDefault(craft.id(),0));
        if(craft!=null && g.db.page(id).active.containsKey(o.issuer()))
            b.key("接着看信",q->g.arcs.show(q,o.issuer()));
        if(craft!=null) g.parcels.button(b,g.db.page(id),g.db.town(),o.issuer());
        b.key("领取到背包",q->{ int n=g.vault.claim(q,prize); q.sendMessage("已领取 "+g.vault.label(prize)+" ×"+n+"。"); });
        b.key("再看一眼",q->g.reception.open(q,o.issuer()));
        b.key("个人箱",q->g.desk.pocket(q,0)).back().open("交易回执  /  "+who(o.issuer()));
    }

    void board(Player p,int section,int page) {
        refresh();
        var b=g.desk.new Panel(p);
        var c=g.db.town();
        var u=g.db.page(p.getUniqueId());
        boolean publicHall=section==0;
        List<Order> list=c.offers.values().stream().filter(o->publicHall?common(o) && policy.needBatch(c,o):
            !common(o) && residents.containsKey(o.issuer()) && (section==1?!sale(o):sale(o)))
            .sorted(Comparator.comparingInt(o->room(c,u,o)==0?2:o.issuer().equals(c.focus)?0:1)).toList();
        int n=Math.max(1,(list.size()+5)/6);
        int i=Math.max(0,Math.min(n-1,page));
        b.badge(publicHall?Material.CHEST:section==1?Material.WRITABLE_BOOK:Material.EMERALD,
            List.of("公会缺货","街坊收购","今日货摊").get(section)+"   "+(i+1)+" / "+n,brief(c));
        b.line(publicHall?"交到公会仓才计入会籍。廊下四口双箱可自由存取。":"找到本人才能成交。价格按一批计算，单位为绿宝石。",MUTED);
        if(list.isEmpty()) b.line("今日已齐。看看街坊有什么需要吧。");
        for(Order o:list.subList(i*6,Math.min(list.size(),i*6+6))) {
            String title=(publicHall?"":who(o.issuer())+" · ")+g.vault.label(o.kind())+"×"+o.count()+" "+(sale(o)?"−":"+")+o.coins();
            b.key(title,o.title()+" · "+where(o.issuer()),room(c,u,o)>0?TEAL:MUTED,q->quote(q,o));
        }
        if(i>0) b.key("上一页",q->board(q,section,i-1));
        if(i+1<n) b.key("下一页",q->board(q,section,i+1));
        if(section!=0) b.key("公会缺货",q->board(q,0,0));
        if(section!=1) b.key("街坊收购",q->board(q,1,0));
        if(section!=2) b.key("今日货摊",q->board(q,2,0));
        b.key("个人箱",q->g.desk.pocket(q,0)).back().open("西街  /  公会交易板");
    }
    void paper(Player p) {
        tick();
        var b=g.desk.new Panel(p);
        var c=g.db.town();
        var project=current(c);
        b.badge(Material.WRITTEN_BOOK,c.headline,brief(c));
        b.line(c.lastResult);
        if(!c.benefit.isEmpty()) b.line("上期办成了「"+title(c.benefit)+"」，相关店家减一枚。历次竣工 "+c.contracts+" 项。",GOLDEN);
        b.line("牵头 "+who(project.lead())+"  ·  接应 "+who(project.second())+"   ·  "+
            "前哨关切 "+g.routes.find(c.pressure).shortName(),TEAL);
        b.line("本期交货 "+c.deliveries+"    售出 "+c.sales+"    远征 "+c.cleared+"    归档 "+c.journeys,MUTED);
        if(!c.partners.isEmpty() || !c.pendingPartners.isEmpty())
            b.line("两家合办 · 今日同业价 "+c.partners.size()+" 家   明日优先 "+c.pendingPartners.size()+" 家",TEAL);
        if(!c.handoffs.isEmpty() || !c.routes.isEmpty())
            b.line("捎货 · 今日惠及 "+c.routes.size()+" 家   明日优先 "+c.handoffs.size()+" 家",TEAL);
        if(!c.lamps.isEmpty()) b.line("归灯手记   低檐 "+c.lamps.getOrDefault("lantern",0)+
            "   末班船 "+c.lamps.getOrDefault("convoy",0)+"   已点亮 "+
            c.lamps.keySet().stream().filter(k->k.startsWith("chapter")).count()+" / 7",GOLDEN);
        if(!c.choice.isEmpty()) b.line("明晨优先 · "+title(c.choice),GOLDEN);
        for(String news:c.news.stream().limit(3).toList()) b.line("· "+news,IVORY);
        g.bulletin.headline(b,c);
        b.key("找"+who(project.lead()),q->g.reception.open(q,project.lead()))
            .key("前哨路签",q->g.desk.site(q,g.routes.find(c.pressure),0,0))
            .key("公会缺货",q->board(q,0,0)).back().open("灯河晨报  /  每日五时换刊");
    }
}
