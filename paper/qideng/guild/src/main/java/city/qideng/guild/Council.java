package city.qideng.guild;

import static city.qideng.guild.Ledger.*;
import java.util.*;

/** Inputs are published facts only. No chat history, model requests, per-tick simulation or random story rolls. */
final class Council {
    record Craft(String id,String title,String raw,int in,String item,int out,int pay,int cost,String friend,String line) {}
    record Short(String key,String title,String item,int below,int count,int fame,int pay) {}
    record Project(String id,String title,String lead,String second,String need,String district,String payoff) {}
    static final Map<String,Project> PROJECTS=Map.of(
        "lantern",new Project("lantern","夜航复灯","r09","r02","TORCH","白石镇","渡口点起夜灯，下一班船带回两封迟信。"),
        "relief",new Project("relief","把药送上末班船","r01","r10","BREAD","云津里","药箱抵达，夜班船工把一张没写名字的船票交回了柜台。"),
        "bridge",new Project("bridge","雨后修桥","r07","r08","OAK_PLANKS","杉岚宿","旧桥重新通行，桥下露出一块有年款的界石。"),
        "survey",new Project("survey","重绘驿路","r05","s02","STONE_BRICKS","杉岚宿","新图挂上公会墙，商队愿意带回远方的货样。"),
        "convoy",new Project("convoy","三镇合市","s00","s21","COPPER_INGOT","云津里","三镇货摊开齐了，帐篷下有人唱起旧城的小调。"),
        "archive",new Project("archive","把失散的名字写回来","r03","s24","REDSTONE","白石镇","修好的钟响了，书院把一页捐工姓名封进灯座。"),
        "watch",new Project("watch","前哨换防","ward","armor","IRON_INGOT","百工渡","守渡人全数报到，归队册里多了一幅山口的草图。"));
    static final List<String> PATH=List.of("lantern","relief","bridge","watch","survey","convoy","archive");
    final Map<String,Craft> crafts;
    final List<Short> supplies;
    final List<String> sites;
    Council(List<Craft> jobs,List<Short> board,List<String> sites) {
        var map=new LinkedHashMap<String,Craft>();
        for(Craft job:jobs) {
            if(job.in<=0 || job.out<=0 || job.pay<=0 || job.cost<=job.pay || map.put(job.id,job)!=null)
                throw new IllegalArgumentException("invalid trade "+job.id);
        }
        for(Craft job:jobs) if(!map.containsKey(job.friend) || job.friend.equals(job.id))
            throw new IllegalArgumentException("unconfirmed handoff "+job.id);
        this.crafts=Collections.unmodifiableMap(map);
        this.supplies=List.copyOf(board);
        this.sites=List.copyOf(sites);
    }
    static Project current(Town c) { return PROJECTS.get(c.situation); }
    static String title(String key) {
        var p=PROJECTS.get(key);
        return p==null?"开埠":p.title();
    }
    static int left(Town c,Order o) { return Math.max(0,o.limit()-c.exchanged.getOrDefault(o.key(),0)); }
    static boolean sale(Order o) { return o.side().equals("sale"); }
    static boolean common(Order o) { return o.side().equals("supply"); }
    static int room(Town c,Page u,Order o) {
        int permitted=u.day==c.day?u.daily.getOrDefault("order:"+o.key(),0):0;
        int world=left(c,o);
        int cap=common(o)?2:sale(o)?3:1;
        if(!common(o) && Apprentices.master(u,o.issuer())) ++cap;
        if(sale(o)) world=Math.min(world,c.reserves.getOrDefault(o.issuer(),0)/o.count());
        return Math.max(0,Math.min(cap-permitted,world));
    }
    static String pressure(Town c,List<String> sites) {
        return sites.stream().min(Comparator.comparingInt((String id)->c.incidents.getOrDefault(id,0))
            .thenComparingInt(id->Math.floorMod(sites.indexOf(id)-c.season,sites.size()))).orElseThrow();
    }
    private int needs(Town c,String material) {
        for(var s:supplies) if(s.item.equals(material)) return Math.max(0,s.below-c.supply(material));
        return 0;
    }
    int shortage(Town c,Order order) { return needs(c,order.kind()); }
    private String choose(Town c,long day,boolean wet) {
        if(!c.mandate.isBlank() && PROJECTS.containsKey(c.mandate) && !c.mandate.equals(c.situation)) return c.mandate;
        int best=Integer.MIN_VALUE;
        String id="";
        for(String k:PATH) {
            if(c.situation.equals(k)) continue;
            Project p=PROJECTS.get(k);
            int n=Math.min(7,(needs(c,p.need)+5)/6)+c.votes.getOrDefault(k,0)*3;
            if(wet && k.equals("bridge")) n+=12;
            if(c.cleared>=2 && k.equals("convoy")) n+=8;
            if(c.cleared==0 && k.equals("watch")) n+=3;
            if(c.deliveries>=4 && k.equals("survey")) n+=6;
            if(c.journeys>=2 && k.equals("archive")) n+=6;
            n+=Math.floorMod(Objects.hash(day,k,c.season),3);
            if(n>best) { best=n; id=k; }
        }
        return id;
    }
    /** No replay of missed days. A finished project changes the next day's priority and consumes actual reserves. */
    void dawn(Town c,long day,boolean rain,Map<String,String> intentions) {
        if(day<=c.day) return;
        boolean first=c.day==0;
        c.wet=rain;
        if(first) {
            c.situation=choose(c,day,rain);
            c.opening=day;
            for(var a:crafts.values()) c.reserves.put(a.id,a.out);
            c.lastResult="公会重开，西街的柜台还缺一份巡路记录。";
        } else if(c.progress>=c.need || day-c.opening>=4) {
            boolean complete=c.progress>=c.need;
            var old=current(c);
            String next=choose(c,day,rain);
            c.lastResult=complete?old.payoff:"「"+old.title+"」只完成 "+c.progress+"/"+c.need+"。未用物资转存，先办下一件急事。";
            c.legacy=c.situation;
            c.benefit=complete?c.situation:"";
            if(complete) {
                change(c.works,c.situation,1);
                ++c.contracts;
                // Only the guild's virtual warehouse contributes. Never remove goods from public chests.
                int amount=Math.min(8,c.stock(old.need));
                if(amount>0) c.put(old.need,-amount);
            }
            Replies.seal(c);
            push(c.history,"第"+c.season+"期 · "+c.lastResult,8);
            c.news(c.lastResult);
            ++c.season;
            c.opening=day; c.situation=next;
            c.progress=0; c.cleared=0; c.deliveries=0; c.journeys=0; c.sales=0;
            c.votes.clear(); c.activity.clear(); c.mandate=""; c.choice="";
        }
        c.dispatches.clear(); c.filed.clear();
        c.dispatches.addAll(c.newLeads);
        c.newLeads.clear();
        c.routes.clear();
        c.routes.addAll(c.handoffs);
        c.handoffs.clear();
        c.partners.clear();
        c.partners.addAll(c.pendingPartners);
        c.pendingPartners.clear();
        c.day=day;
        c.need=12+Math.min(8,c.season-1);
        c.pressure=pressure(c,sites);
        c.exchanged.clear(); c.made.clear(); c.clients.clear();
        c.offers.clear();
        c.headline=title(c.situation)+" · "+(rain?"晨雨未歇":"晨钟已响");
        c.focus=current(c).lead();
        // Service yesterday's return trips and collaborations once per store, never once per player. Issue all quotes only
        // after production so two shops using the same raw goods see the same available stock.
        var queue=new ArrayList<>(crafts.values());
        Collections.rotate(queue,-Math.floorMod(day,queue.size()));
        var preferred=new HashSet<>(c.routes);
        preferred.addAll(c.partners);
        for(int pass=0;pass<2;pass++)
            for(Craft a:queue) if(preferred.contains(a.id)) produce(c,a);
        for(Craft a:queue) if(!preferred.contains(a.id)) produce(c,a);
        for(Craft a:crafts.values()) {
            boolean priority=priority(c,a);
            int remaining=c.reserves.getOrDefault(a.id,0);
            int available=Math.max(0,3-c.stock(a.raw)/Math.max(1,a.in*2));
            int demand=remaining<a.out?2:0;
            int limit=Math.min(6,available+demand+(priority?2:0));
            boolean opened=benefits(c,a) || preferred.contains(a.id);
            int bonus=priority && remaining<=a.out?1:0;
            String motive=remaining<a.out?"上一批售罄，等原料到店。":priority?
                "公会正在办「"+title(c.situation)+"」。":intentions.getOrDefault(a.id,a.line);
            if(limit>0 && (remaining<4*a.out || priority)) {
                var offer=new Order("take:"+a.id,a.id,"take",a.title,a.raw,a.in,a.pay+bonus,priority?5:3,limit,motive);
                c.offers.put(offer.key(),offer);
            }
            int price=Math.max(a.pay,a.cost+(remaining<a.out?1:0)-(remaining>=3*a.out || opened?1:0));
            var order=new Order("sale:"+a.id,a.id,"sale",a.title,a.item,a.out,price,0,8,c.routes.contains(a.id)?"昨天街坊替店里捎过货，今天减一枚。"+a.line:
                c.partners.contains(a.id)?"昨日两家合办，今天按同业价卖。"+a.line:opened?"上期「"+title(c.benefit)+"」办成了，这期给街坊减一枚。"+a.line:a.line);
            c.offers.put(order.key(),order);
        }
        for(var s:supplies) {
            var o=new Order(s.key,"alia","supply",s.title,s.item,s.count,s.pay,s.fame,
                Math.min(8,(s.below+s.count-1)/s.count),"公共箱与公会仓合计少于 "+s.below+" 份时收购。");
            c.offers.put(s.key,o);
        }
    }
    static boolean benefits(Town c,Craft a) {
        var done=PROJECTS.get(c.benefit);
        if(done==null) return false;
        return done.lead.equals(a.id) || done.second.equals(a.id) || done.need.equals(a.item) || done.need.equals(a.raw);
    }
    boolean priority(Town c,Craft a) {
        var project=current(c);
        return project.lead.equals(a.id) || project.second.equals(a.id) || project.need.equals(a.raw)
            || project.need.equals(a.item);
    }
    private void produce(Town c,Craft a) {
        int n=c.reserves.getOrDefault(a.id,0);
        if(n>=4*a.out || c.stock(a.raw)<a.in || c.made.getOrDefault(a.id,0)>=6) return;
        c.put(a.raw,-a.in);
        change(c.reserves,a.id,a.out);
        change(c.made,a.id,1);
        ++c.work;
    }
    void validate(Town c,Page p,Order o,long date) {
        check(date==c.day && o.equals(c.offers.get(o.key())),"换日了，来看看今天的新货单。");
        if(common(o)) check(needBatch(c,o),"公会已经收到足够的这一批物资。");
        check(room(c,p,o)>0,sale(o)?"这批已经卖完或今天已买足。":"今天这份委托已经收齐。");
    }
    boolean needBatch(Town c,Order o) { return !common(o) || needs(c,o.kind())>=o.count(); }
    void exchange(Page p,Town c,Order o,long date) {
        validate(c,p,o,date);
        p.date(date);
        boolean buying=sale(o);
        if(buying) {
            p.take("EMERALD",o.coins());
            change(c.reserves,o.issuer(),-o.count());
            p.give(o.kind(),o.count());
            p.spending+=o.coins();
            ++c.sales;
        } else {
            p.take(o.kind(),o.count());
            c.put(o.kind(),o.count());
            p.earn(o.fame(),o.coins());
            ++p.deliveries; ++c.deliveries;
            p.worked(c.day);
        }
        change(c.exchanged,o.key(),1);
        change(p.daily,"order:"+o.key(),1);
        change(p.esteem,o.issuer(),1);
        change(c.clients,o.issuer(),1);
        p.lastTrade=o.issuer();
        Craft a=crafts.get(o.issuer());
        if(a!=null) produce(c,a);
        if(!buying) contribute(p,c,"supply",common(o)?2:1,common(o)?"relief":vote(a));
        else if(p.daily.get("order:"+o.key())==1) contribute(p,c,"stall",1,"convoy");
        if(c.exchanged.get(o.key())==1) c.news("「"+o.title()+"」"+(buying?"有了今天的第一笔买卖。":"收到了第一批物资。"));
    }
    private static String vote(Craft a) {
        return switch(a.raw) {
            case "WHEAT","GLASS_BOTTLE","CARROT","SUGAR_CANE","COD","SALMON","POTATO" -> "relief";
            case "INK_SAC","PAPER","BOOK","LAPIS_LAZULI" -> "archive";
            case "BAMBOO","COBBLESTONE","OAK_PLANKS","ANDESITE" -> "bridge";
            case "IRON_NUGGET","TORCH","COPPER_INGOT" -> "lantern";
            default -> "watch";
        };
    }
    static void contribute(Page p,Town c,String type,int units,String vote) {
        if(c.day==0) return;
        if(p.day>c.day) return;
        p.date(c.day);
        // Repeating one easy activity cannot decide a whole civic project for everyone.
        if(p.daily.getOrDefault("vote:"+type,0)>=3 || c.progress>=c.need) return;
        change(p.daily,"vote:"+type,1);
        change(c.activity,type,1);
        if(PROJECTS.containsKey(vote)) change(c.votes,vote,1);
        c.progress=Math.min(c.need,c.progress+units);
        if(c.progress>=c.need) {
            c.choice=c.votes.entrySet().stream().filter(e->!e.getKey().equals(c.situation))
                .max(Map.Entry.<String,Integer>comparingByValue().thenComparing(Map.Entry.comparingByKey()))
                .map(Map.Entry::getKey).orElse("");
            c.mandate=c.choice;
            c.news("「"+title(c.situation)+"」已筹齐。"+(c.choice.isEmpty()?"明晨议下一程。":"明晨优先办「"+title(c.choice)+"」。"));
        }
    }
}
