package city.qideng.workshop;

import java.util.*;
import net.kyori.adventure.text.Component;
import org.bukkit.*;
import org.bukkit.entity.Player;
import org.bukkit.event.*;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.inventory.ItemStack;
import static city.qideng.workshop.Job.*;
import static city.qideng.workshop.Slate.Choice;
import static net.kyori.adventure.text.format.NamedTextColor.*;

/** Native menus and short text commands share the same location, session and mutation checks. */
final class Counter implements Listener {
    private final Workshop plugin;
    private final Pier pier;
    private final Slate slate;
    private final Stores stores;
    private record Editor(UUID player,long until) {}
    private final EnumMap<Job,Editor> editors=new EnumMap<>(Job.class);
    private final Map<UUID,Integer> recent=new HashMap<>();

    Counter(Workshop plugin) {
        this.plugin=plugin; pier=plugin.pier;
        slate=new Slate(plugin);
        stores=new Stores(this);
    }
    void clear() { editors.clear(); slate.clear(); recent.clear(); }
    void close() { clear(); }
    @EventHandler public void quit(PlayerQuitEvent event) {
        var p=event.getPlayer();
        slate.forget(p);
        recent.remove(p.getUniqueId());
        editors.values().removeIf(edit->edit.player().equals(p.getUniqueId()));
    }
    private boolean accept(Player p) {
        if(!Workshop.visitor(p)) return false;
        var uuid=p.getUniqueId();
        if(plugin.step<recent.getOrDefault(uuid,-1)) return false;
        recent.put(uuid,plugin.step+2);
        slate.forget(p);
        return true;
    }
    private boolean near(Player p,Location loc,double radius) {
        return loc.getWorld()==p.getWorld() && p.getLocation().distanceSquared(loc)<=radius*radius;
    }
    private boolean at(Player p,Job job) {
        if(!plugin.active() || !Workshop.visitor(p) || !pier.station(job)) return false;
        var w=plugin.crew.workers.get(job);
        return w!=null && w.mob.isValid() && (near(p,pier.at(job.desk),5)
            || near(p,w.mob.getLocation(),4) && p.hasLineOfSight(w.mob));
    }
    private static String direction(Job j) {
        return (j.desk.x()<0?"西廊":"东廊")+"  "+(Pier.X+j.desk.x())+"  "+Pier.Y+"  "+(Pier.Z+j.desk.z());
    }
    private static void tell(Player p,String text) {
        p.sendMessage(Component.text("〔百工渡〕",GOLD).append(Component.text(text,WHITE)));
    }
    private boolean require(Player p,Job j) {
        if(at(p,j)) return true;
        tell(p,"请到"+j.name+"的工作台旁再试 · "+direction(j)+"。");
        return false;
    }
    private void go(Player p) {
        if(!Workshop.visitor(p)) return;
        if(!Bukkit.getPluginManager().isPluginEnabled("QidengCommons")
                || !p.performCommand("qidengcommons:warp yard")) tell(p,"沿云津里东桥向南，在 37 72 5 找月门。");
    }
    void command(Player p,String[] args) {
        if(!accept(p)) return;
        if(args.length==0) { book(p); return; }
        var verb=args[0].toLowerCase(Locale.ROOT);
        switch(verb) {
            case "go" -> go(p);
            case "status" -> status(p);
            case "drill" -> plugin.watch.drill(p);
            case "help" -> help(p);
            default -> {
                Job job=Job.find(verb);
                if(job==null) { help(p); return; }
                if(args.length==1) { panel(p,job); return; }
                if(args.length==2 && args[1].equals("stock")) { stock(p,job); return; }
                if(args.length==2 && args[1].equals("done")) { leave(p,job); return; }
                change(p,job,Arrays.copyOfRange(args,1,args.length),false);
            }
        }
    }
    private void help(Player p) {
        tell(p,"/workshop go 到东桥。看进度用 /workshop status，铜钟旁用 /workshop drill。");
        tell(p,"潜行右键工匠或右键工作台选单。右键相邻木桶查看公仓或确认捐料。");
        tell(p,"/workshop <smith|armor|cleric|fletch|sheep|flag|ward> [stock|pause|resume|done]");
        tell(p,"试试 /workshop cleric slow plain vat 或 /workshop flag haste。输入 done 交还配置权。");
    }
    private void status(Player p) {
        if(!plugin.active() || !plugin.nearby(p,Pier.RANGE)) {
            tell(p,"沿东桥进月门，靠近后开工。输入 /workshop go 前往。"); return;
        }
        for(Job j:values()) {
            var w=plugin.crew.workers.get(j);
            tell(p,j.name+" · "+w.status()+" ｜ "+Orders.summary(plugin.crew.read(j)).replace('\n',' '));
        }
        tell(p,"守渡队 · "+(plugin.watch.away()?"南场演练中":"驻守渡口")+" · 靠近铜钟用 /workshop drill");
    }
    void block(Player p,Job j,boolean barrel) {
        if(!accept(p)) return;
        if(j==null) bell(p);
        else if(barrel) stock(p,j);
        else panel(p,j);
    }
    void visit(Player p,Crew.Worker w) {
        if(!accept(p) || !near(p,w.mob.getLocation(),5) || !p.hasLineOfSight(w.mob)) return;
        if(p.isSneaking()) panel(p,w.job);
        else {
            tell(p,w.job.name+" · "+w.status()+"。潜行右键查看工单，邻桶可补料。");
            if (Bukkit.getPluginManager().isPluginEnabled("QidengSociety"))
                p.sendMessage(Component.text("「与"+w.job.name+"聊聊」",AQUA)
                    .clickEvent(net.kyori.adventure.text.event.ClickEvent.runCommand("/folk "+w.job.id)));
            w.say(w.status());
        }
    }
    private void book(Player p) {
        var options=new ArrayList<Choice>();
        for(Job j:values()) options.add(new Choice(j.name+" · "+j.title,j.desk.x()<0?YELLOW:AQUA,
                direction(j)+"\n"+j.description,()->panel(p,j)));
        options.add(new Choice("铜钟 · 演练",GOLD,()->bell(p)));
        options.add(new Choice("前往东桥",GREEN,()->go(p)));
        options.add(new Choice("查今日工单",()->status(p)));
        slate.show(p,Material.WRITABLE_BOOK,"百工渡  ·  七行工坊簿","沿东桥过月门，南行至铜钟",
            "西廊锻造、剪羊毛、守灯。东廊调药、制箭、织旗。\n潜行右键工匠或右键工作台接洽，查看邻桶可补料。",2,options);
    }
    private void bell(Player p) {
        String state=plugin.nearby(p,6) && plugin.active()?
            "护甲 "+Outfit.coverage(plugin.crew.read(ARMOR))+"　药箭 "+plugin.crew.read(FLETCH).gear("quiver").getAmount()
            +"/8　守护 "+plugin.crew.trades.seconds()+" 秒":"请到东桥以南的铜钟旁 · 38 72 18";
        slate.show(p,Material.BELL,"守渡队  ·  南场演练",state,
                "等前卫阿砾和弓手弦星拿到装备、药箭后，敲钟开练。跟着他们和水路巡哨泊青去南场，回来再看工匠补修。\n演练仅影响场上队员，不掉落战利品。",
                2,List.of(new Choice("敲钟开练",GOLD,()->plugin.watch.drill(p)),new Choice("回到工坊簿",()->book(p))));
    }

    Stock bin(Job j) { return plugin.crew.read(j); }
    boolean barrel(Player p,Job j) {
        if(plugin.active() && Workshop.visitor(p) && pier.station(j) && near(p,pier.at(j.barrel),5)) return true;
        tell(p,"请走到"+j.name+"的木桶旁 · "+(Pier.X+j.barrel.x())+" 72 "+(Pier.Z+j.barrel.z())+"。");
        return false;
    }
    void stock(Player p,Job j) {
        if(!barrel(p,j)) return;
        var stock=bin(j);
        List<Choice> choices=new ArrayList<>();
        stores.options(p,stock,choices,slate);
        choices.add(new Choice("回到工单",()->panel(p,j)));
        choices.add(new Choice("刷新余量",()->stock(p,j)));
        slate.show(p,Material.BARREL,"百工公仓  ·  "+j.name,Orders.summary(stock),
                Orders.contents(stock)+"\n\n生存模式手持所需的普通原料可捐入公仓。捐入后供全渡口使用，不能撤回。",2,choices);
    }
    private boolean mayEdit(Player p,Job j) {
        var edit=editors.get(j);
        if(edit==null || edit.player().equals(p.getUniqueId()) || edit.until()<=System.currentTimeMillis()) return true;
        var owner=Bukkit.getPlayer(edit.player());
        return owner==null || !at(owner,j);
    }
    private void leave(Player p,Job j) {
        editors.computeIfPresent(j,(key,edit)->edit.player().equals(p.getUniqueId())?null:edit);
        tell(p,"已离开"+j.name+"的工单。");
    }
    private void change(Player p,Job job,String[] args,boolean ui) {
        if(!require(p,job)) return;
        if(!mayEdit(p,job)) { tell(p,"这份工单正有人调整，最多等 45 秒，期间仍可补料。"); return; }
        var b=bin(job);
        if(!Orders.change(b,args)) { tell(p,"工单选项无效，未改动。输入 /workshop "+job.id+" 查看适用选项。"); return; }
        b.save();
        editors.put(job,new Editor(p.getUniqueId(),System.currentTimeMillis()+45_000));
        var w=plugin.crew.workers.get(job);
        w.reset("重新核对工单",2);
        String state=b.paused()?"小憩中，三分钟内自动复工":"已接单";
        tell(p,job.name+" · "+state+" · "+Orders.summary(b).replace('\n',' '));
        if(ui) panel(p,job);
    }
    private Choice order(Player p,Job j,String label,String... args) {
        return new Choice(label,()->change(p,j,args,true));
    }
    private Choice toggle(Player p,Stock b,String name,String field,String verb) {
        boolean on=b.n(field)==0;
        return new Choice(name+" · "+Orders.on(on),on?GREEN:GRAY,"点击"+(on?"暂停":"启用")+name,
                ()->change(p,b.job,new String[]{verb,on?"off":"on"},true));
    }
    private void panel(Player p,Job j) {
        if(!at(p,j)) {
            slate.show(p,j.block,j.name+"  ·  "+j.title,direction(j),j.description+"\n靠近工匠或工作台即可调整工单。",2,
                List.of(new Choice("前往东桥",GREEN,()->go(p)),new Choice("回到工坊簿",()->book(p))));
            return;
        }
        var w=plugin.crew.workers.get(j);
        var b=bin(j);
        var choices=new ArrayList<Choice>();
        String details=switch(j) {
            case SMITH -> {
                choices.add(new Choice("选择配装",GOLD,()->forge(p)));
                choices.add(toggle(p,b,"自动修补","no_repair","repair"));
                choices.add(toggle(p,b,"前卫配装","skip0","front"));
                choices.add(toggle(p,b,"弓手配装","skip1","archer"));
                choices.add(toggle(p,b,"巡哨配装","skip2","diver"));
                yield "优先配齐空手队员。换装时保留旧件，再选可复用。";
            }
            case ARMOR -> {
                choices.add(toggle(p,b,"自动补齐","no_fit","fit"));
                choices.add(toggle(p,b,"自动修补","no_repair","repair"));
                yield "每次修好一件消耗一枚铁锭。已修 "+b.n("mended")+" 件。";
            }
            case CLERIC -> {
                choices.add(new Choice("选药方 · 十九味",GOLD,()->formulas(p,0)));
                choices.add(order(p,j,"留锅给制箭师","vat"));
                choices.add(order(p,j,"改装普通瓶","bottle"));
                choices.add(order(p,j,"改装喷溅瓶","splash"));
                yield "每锅三份。已投入的药材会保留，改方从下一锅生效。装瓶方式随时可换。";
            }
            case FLETCH -> "每次演练射击有一半机会耗一支药箭，箭囊清空后再送一束。";
            case SHEEP -> "羊在草地上歇息 90 秒后重新长毛。公仓会给制图师留足白羊毛。";
            case FLAG -> {
                choices.add(new Choice("选择纹样 · 十一种",GOLD,()->patterns(p)));
                if(b.n("layers")==6) choices.add(new Choice("重织新旗",YELLOW,()->renew(p)));
                yield "每层有两成机会染成异纹。同纹不重复叠加。";
            }
            case WARD -> "铜钟周围 14 格内每秒为旅人与守卫恢复 1 点生命，削弱敌人并标亮袭击者。暂停只影响续灯。";
        };
        choices.add(order(p,j,b.paused()?"立即复工":"小憩三分钟",b.paused()?"resume":"pause"));
        choices.add(new Choice("查看公仓",AQUA,()->stock(p,j)));
        choices.add(new Choice("刷新工单",()->panel(p,j)));
        choices.add(new Choice("交还工单",()->leave(p,j)));
        String body=Orders.summary(b)+"\n"+j.description+"\n"+details
            +(mayEdit(p,j)?"":"\n有旅人正在调整，暂时只读。");
        slate.show(p,j.block,j.name+"  ·  "+j.title,w.status(),body,2,choices);
    }

    private void forge(Player p) {
        if(!require(p,SMITH)) return;
        List<Choice> choices=new ArrayList<>();
        var b=bin(SMITH);
        for(var kind:Order.values()) {
            String member=kind==Order.BOWKIT?"弦星":kind==Order.FORK?"泊青":"阿砾";
            choices.add(new Choice(member+" · "+kind.title,GOLD,Outfit.recipe(kind),
                ()->change(p,SMITH,new String[]{kind.name()},true)));
        }
        choices.add(new Choice("返回",()->panel(p,SMITH)));
        slate.show(p,SMITH.block,"砺川  ·  配装簿",Orders.summary(b),
                "先补齐空手队员。再按工单换装，旧件留在架上。\n指向选项可查看第一次制作所需的原料。",2,choices);
    }
    private void formulas(Player p,int page) {
        if(!require(p,CLERIC)) return;
        List<Choice> choices=new ArrayList<>();
        for(var f:Formula.values()) if(f.ordinal()/10==page)
            choices.add(new Choice(f.title,()->strength(p,f)));
        choices.add(new Choice(page==0?"下一页 →":"← 上一页",GOLD,()->formulas(p,1-page)));
        choices.add(new Choice("返回",()->panel(p,CLERIC)));
        slate.show(p,CLERIC.block,"兰芷  ·  选药方 "+(page+1)+"/2","第一步 · 选主方",
                "下一步选择原方、红石延时或荧石强化。",2,choices);
    }
    private void strength(Player p,Formula f) {
        if(!require(p,CLERIC)) return;
        var choices=new ArrayList<Choice>();
        for(var boost:List.of("plain","long","strong")) if(f.allows(boost))
            choices.add(new Choice(Orders.boost(boost),()->bottle(p,f,boost)));
        String ingredients=String.join(" → ",f.steps("plain").stream().map(Trades::name).toList());
        choices.add(new Choice("重选",()->formulas(p,f.ordinal()/10)));
        slate.show(p,CLERIC.block,"兰芷  ·  "+f.title,"第二步 · 选火候",ingredients,2,choices);
    }
    private void bottle(Player p,Formula f,String boost) {
        if(!require(p,CLERIC)) return;
        var choices=new ArrayList<Choice>();
        for(var v:List.of("vat","bottle","splash"))
            choices.add(order(p,CLERIC,Orders.vessel(v),f.name(),boost,v));
        choices.add(new Choice("返回",()->strength(p,f)));
        slate.show(p,Material.GLASS_BOTTLE,"兰芷  ·  "+f.title+" · "+Orders.boost(boost),"第三步 · 选用途",
                "留锅供制箭师浸箭，装瓶每份用一个玻璃瓶。喷溅瓶还要一份火药。此项也会影响锅中余液。",2,choices);
    }
    private void patterns(Player p) {
        if(!require(p,FLAG)) return;
        var choices=new ArrayList<Choice>();
        for(var goal:PatternGoal.values()) choices.add(new Choice(goal.title,AQUA,goal.description,
                ()->change(p,FLAG,new String[]{goal.name()},true)));
        choices.add(new Choice("返回",()->panel(p,FLAG)));
        slate.show(p,Material.WHITE_BANNER,"锦书  ·  织纹","从下一层起，期望织成的纹样",
                "指向选项查看效果。每层两分钟，八成如愿，两成另成一纹。",3,choices);
    }
    private void renew(Player p) {
        if(!require(p,FLAG)) return;
        slate.show(p,Material.WHITE_BANNER,"锦书  ·  重织","新旗就位后，旧旗的效果会消失",
                "消耗六团白羊毛和一根木棍，从素旗重新织起。",2,
                List.of(order(p,FLAG,"确认重织","renew"),new Choice("保留旧旗",()->panel(p,FLAG))));
    }
}
