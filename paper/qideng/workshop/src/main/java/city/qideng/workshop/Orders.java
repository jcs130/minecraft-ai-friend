package city.qideng.workshop;

import java.util.*;
import org.bukkit.inventory.ItemStack;
import static city.qideng.workshop.Job.*;

/** Allow-list shared by native Dialog replies and command users. */
final class Orders {
    private Orders() {}
    static String summary(Stock bin) {
        return switch(bin.job) {
            case SMITH -> "前卫 "+(bin.n("skip0")==1?"暂停":Outfit.plan(bin,0).title)
                    +" · 弓手 "+(bin.n("skip1")==1?"暂停":"弓")+" · 巡哨 "+(bin.n("skip2")==1?"暂停":"三叉戟")+"\n补修"+on(bin.n("no_repair")==0);
            case ARMOR -> "已穿戴 "+Outfit.coverage(bin)+" · 自动补齐"+on(bin.n("no_fit")==0)
                    +" · 补修"+on(bin.n("no_repair")==0);
            case CLERIC -> Brewery.report(bin)+"\n"+(bin.n("queued")==1?
                    "下一锅 "+Formula.valueOf(bin.get("next","SLOW")).title:"配方 "+Formula.choice(bin).title)
                    +" · "+vessel(Brewery.vessel(bin));
            case FLETCH -> "累计浸染 "+bin.n("dyed")+" 支 · 箭袋 "+bin.gear("quiver").getAmount()+"/8";
            case SHEEP -> "累计剪得 "+bin.n("wool")+" 团 · 成旗需六团白羊毛";
            case FLAG -> "期望 "+PatternGoal.choice(bin).title+" · "+Cloth.list(bin);
            case WARD -> "余时 "+Math.max(0,(bin.time("until")-System.currentTimeMillis()+999)/1000)+" 秒 · 续灯"+on(!bin.paused());
        };
    }

    static String on(boolean enabled) { return enabled?"开":"关"; }
    static String vessel(String mode) {
        return switch(mode) {case "bottle"->"装瓶"; case "splash"->"喷溅瓶"; default->"留锅";};
    }
    static String boost(String mode) {
        return switch(mode) {case "long"->"红石延时"; case "strong"->"荧石强化"; default->"原方";};
    }

    static boolean change(Stock stock,String[] args) {
        Job job=stock.job;
        if(args.length==1) {
            switch(args[0]) {
                case "pause","resume" -> {
                    stock.deadline("pause_until",args[0].equals("pause")?System.currentTimeMillis()+180_000:0);
                    return true;
                }
                case "renew" -> {
                    if(job!=FLAG || stock.n("layers")!=6) return false;
                    stock.set("replace",1); return true;
                }
                case "vat","bottle","splash" -> {
                    if(job!=CLERIC) return false;
                    stock.put("bottling",args[0]); return true;
                }
            }
            if(job==FLAG) {
                for(var goal:PatternGoal.values()) if(goal.name().equalsIgnoreCase(args[0]) || goal.title.equals(args[0])) {
                    stock.put("goal",goal.name());
                    return true;
                }
            }
            if(job==SMITH) {
                for(var order:Order.values()) if(order.name().equalsIgnoreCase(args[0]) || order.title.equals(args[0])) {
                    if(order==Order.BOWKIT) stock.set("skip1",0);
                    else if(order==Order.FORK) stock.set("skip2",0);
                    else {
                        stock.put("order",order.name());
                        stock.set("skip0",0);
                    }
                    return true;
                }
            }
        }
        if(args.length==2 && (args[1].equals("on") || args[1].equals("off"))) {
            int disabled=args[1].equals("on")?0:1;
            if(args[0].equals("repair") && (job==ARMOR || job==SMITH)) stock.set("no_repair",disabled);
            else if(args[0].equals("fit") && job==ARMOR) stock.set("no_fit",disabled);
            else if(args[0].equals("front") && job==SMITH) stock.set("skip0",disabled);
            else if(args[0].equals("diver") && job==SMITH) stock.set("skip2",disabled);
            else if(args[0].equals("archer") && job==SMITH) stock.set("skip1",disabled);
            else return false;
            return true;
        }
        if(args.length==3 && job==CLERIC && Set.of("vat","bottle","splash").contains(args[2])) {
            for(var formula:Formula.values()) if((formula.name().equalsIgnoreCase(args[0]) || formula.title.equals(args[0]))
                    && formula.allows(args[1])) {
                if(stock.n("stage")>0) {
                    stock.put("next",formula.name());
                    stock.put("next_strength",args[1]);
                    stock.set("queued",1);
                } else {
                    stock.put("formula",formula.name());
                    stock.put("strength",args[1]);
                    stock.set("queued",0);
                }
                stock.put("bottling",args[2]);
                return true;
            }
        }
        return false;
    }
    static String contents(Stock bin) {
        Map<String,Integer> entries=new LinkedHashMap<>();
        for(ItemStack item:bin.items.getStorageContents()) {
            if(item==null || item.isEmpty()) continue;
            String name=Trades.name(item.getType());
            if(item.getItemMeta() instanceof org.bukkit.inventory.meta.PotionMeta meta && meta.getBasePotionType()!=null)
                name=Formula.describe(meta.getBasePotionType())+name;
            entries.merge(name,item.getAmount(),Integer::sum);
        }
        StringJoiner text=new StringJoiner("　");
        entries.forEach((name,count)->text.add(name+"×"+count));
        return entries.isEmpty()?"木桶已空":text.toString();
    }
}
