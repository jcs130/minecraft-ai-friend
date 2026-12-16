package city.qideng.agents;

import city.qideng.ui.Glaze;
import city.qideng.ui.Painted;
import io.papermc.paper.dialog.Dialog;
import io.papermc.paper.registry.data.dialog.ActionButton;
import io.papermc.paper.registry.data.dialog.DialogBase;
import io.papermc.paper.registry.data.dialog.action.DialogAction;
import io.papermc.paper.registry.data.dialog.body.DialogBody;
import io.papermc.paper.registry.data.dialog.input.DialogInput;
import io.papermc.paper.registry.data.dialog.type.DialogType;
import java.sql.SQLException;
import java.time.Duration;
import java.util.*;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickCallback;
import net.kyori.adventure.text.format.TextColor;
import org.bukkit.*;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;
import static city.qideng.agents.Partners.Seat;
import static city.qideng.ui.Painted.*;

/** Every action is a focusable native button. The optional painted frame carries no game state. */
final class PartnerCard {
    private final Partners team;
    PartnerCard(Partners team){this.team=team;}
    private static Component line(String s,TextColor ink){return Component.text(s,ink);}
    private final class Sheet {
        final UUID user,key;
        String prompt="取个小名  ·  二至六个汉字", initial="";
        int limit=6;
        void input(String label,String value,int size){prompt=label;initial=value;limit=size;}
        final String actor;
        final long generation,revision,stock;
        final List<ActionButton> keys=new ArrayList<>();
        final List<Component> lines=new ArrayList<>();
        Sheet(Seat s){
            key=s.window=UUID.randomUUID();user=s.owner.getUniqueId();
            actor=s.profile.actor();generation=team.generation(s.owner,s.body);revision=s.revision;
            stock=team.stocked(s)?s.stock.rev:-1;
        }
        void row(String value,TextColor color){lines.add(line(value,color));}
        void add(String text,String choice){add(text,choice,CREAM);}
        void add(String text,String choice,TextColor color){
            var click=DialogAction.customClick((result,viewer)->{
                if(!(viewer instanceof Player p)||!team.plugin.isEnabled()||!user.equals(p.getUniqueId()))return;
                String typed=switch(choice){
                    case "setName","setOrigin","setWish","sendWords"->result.getText("words");
                    default->null;
                };
                Bukkit.getScheduler().runTask(team.plugin,()->{
                    if(!Partners.eligible(p))return;
                    var s=team.onboardSeat(p);
                    if(s==null||!key.equals(s.window))return;
                    s.window=null;
                    if(s.profile==null||!s.profile.actor().equals(actor)||generation!=team.generation(p,s.body)||revision!=s.revision){
                        p.sendMessage("伙伴的情况有变化，重新打开手册看看吧。");return;
                    }
                    if((choice.startsWith("craft-")||choice.startsWith("order-")||choice.startsWith("job-"))&&(!team.stocked(s)||s.stock.rev!=stock)){
                        p.sendMessage("行囊已经变了，重新确认一次吧。");return;
                    }
                    try{choose(s,choice,typed);}
                    catch(Exception ex){team.fault(p,ex);p.sendMessage("没能确认刚才的操作，请先核对伙伴手册。");}
                });
            },ClickCallback.Options.builder().uses(1).lifetime(Duration.ofSeconds(75)).build());
            keys.add(ActionButton.create(line(text,color),null,139,click));
        }
        void display(Player p,String title,int art,Material icon,boolean name){
            var society=Bukkit.getPluginManager().getPlugin("QidengSociety");
            boolean painted=society!=null && society.isEnabled() && p.getMetadata(Painted.LOADED).stream()
                .anyMatch(v->v.getOwningPlugin()==society&&v.asBoolean());
            var card=painted?Glaze.body(art,title,lines):null;
            var layout=DialogBase.builder(line(title,AMBER)).pause(false).canCloseWithEscape(true);
            if(card!=null)layout.body(List.of(DialogBody.plainMessage(card,320)));
            else {
                Component text=Component.empty();
                for(int i=1;i<lines.size();i++)text=(i==1?text:text.appendNewline()).append(lines.get(i));
                layout.body(List.of(DialogBody.item(new ItemStack(icon),DialogBody.plainMessage(lines.getFirst(),235),
                    false,false,26,26),DialogBody.plainMessage(text,284)));
            }
            if(name)layout.inputs(List.of(DialogInput.text("words",258,line(prompt,JADE),true,initial,limit,null)));
            p.showDialog(Dialog.create(d->d.empty().base(layout.build()).type(DialogType.multiAction(keys,null,2))));
        }
    }
    private void choose(Seat s,String op,String typed) throws SQLException {
        var p=s.owner;
        if(op.startsWith("tone-")||op.equals("setOrigin")||op.equals("setWish")
                ||op.equals("clearOrigin")||op.equals("clearWish")){
            var before=s.character;
            var next=before;
            if(op.startsWith("tone-"))
                next=new CharacterSheet(CharacterSheet.Temper.valueOf(op.substring(5)),before.origin(),before.wish());
            else {
                boolean origin=op.endsWith("Origin");
                var value=op.startsWith("clear")?"":CharacterSheet.clean(typed,origin?56:28);
                if(value==null||op.startsWith("set")&&value.isBlank()){
                    p.sendMessage("请写一句简短的人设，避免联系方式、密码、链接或指令。");
                    show(s,origin?"origin":"wish");return;
                }
                next=new CharacterSheet(before.temper(),origin?value:before.origin(),origin?before.wish():value);
            }
            if(!before.equals(next)){
                team.book.persona(s.profile.actor(),next);
                s.character=next;
                s.revision++;
                p.sendMessage("已记住这份人设。名字、职业和行囊都保留了。");
            }
            show(s,"character");return;
        }
        switch(op){
            case "close" -> {return;}
            case "openWardrobe" -> {p.performCommand("qidengwardrobe:ysm");return;}
            case "more" -> {p.performCommand("qidengcommons:menu");return;}
            case "markBin" -> {team.bins.bind(s);return;}
            case "revokeBin" -> {team.bins.revoke(s);CompanionDuty.message(s,"已经撤销本次箱子授权。");return;}
            case "order-ship" -> {team.bins.order(s,true,null);return;}
            case "bag" -> {team.luggage.open(s);return;}
            case "mail" -> {p.performCommand("qidengcommons:menu connect buddy");return;}
            case "voice" -> {p.performCommand("qdvoice panel");return;}
            case "guide" -> {p.performCommand("qidengcommons:house guide");return;}
            case "on","off" -> {team.active(s,op.equals("on"));return;}
            case "follow" -> {team.duty.begin(s,CompanionDuty.Mode.FOLLOW);return;}
            case "wait" -> {team.duty.begin(s,CompanionDuty.Mode.WAIT);return;}
            case "reap" -> {team.duty.begin(s,CompanionDuty.Mode.FIELD);return;}
            case "stop" -> {team.duty.follow(s);CompanionDuty.message(s,"这就跟上。");return;}
            case "guard","free" -> {team.guard.enable(s,op.equals("guard"));return;}
            case "study" -> {team.study(s);return;}
            case "yes","no" -> {team.care(s,op.equals("yes"));return;}
            case "story","near","food","hello","memory","safe" -> {
                var topic=switch(op){
                    case "story" -> PartnerPolicy.Intent.WORK;
                    case "near" -> PartnerPolicy.Intent.DIRECTION;
                    case "food" -> PartnerPolicy.Intent.FOOD;
                    case "memory" -> PartnerPolicy.Intent.MEMORY;
                    case "safe" -> PartnerPolicy.Intent.SAFETY;
                    default -> PartnerPolicy.Intent.HELLO;
                };
                if(!team.answer(s,topic))p.sendMessage("靠近伙伴，等上一句说完再试。");
                return;
            }
            case "setName","original" -> {
                if(op.equals("setName") && (typed==null || typed.isBlank())){
                    p.sendMessage("先写下你想用的小名吧。");show(s,"name");return;
                }
                team.customize(s,s.profile.role(),op.equals("original")?"":typed.strip());
            }
            default -> {
                if(op.startsWith("dress-")){
                    team.styles.change(s,s.style.outfit(),s.style.voice(),op.substring(6));
                    show(s,"costume");return;
                }
                if(op.startsWith("look-")){
                    team.styles.change(s,Integer.parseInt(op.substring(5)),s.style.voice(),"");
                    show(s,"looks");return;
                }
                if(op.startsWith("timbre-")){
                    team.styles.change(s,s.style.outfit(),op.substring(7),s.style.model());
                    show(s,"role");return;
                }
                if(op.startsWith("demo-")){
                    String key=op.substring(5);team.styles.preview(s,key);show(s,"listen-"+key);return;
                }
                if(op.startsWith("order-")){team.bins.order(s,false,Material.valueOf(op.substring(6)));return;}
                if(op.startsWith("job-")){team.workshop.start(s,op.substring(4));return;}
                if(op.startsWith("craft-")){team.craft.make(s,op.substring(6));return;}
                if(op.startsWith("role-"))team.customize(s,Integer.parseInt(op.substring(5)),s.profile.alias());
                else {show(s,op);return;}
            }
        }
        show(s,"travel");
    }
    void show(Seat s,String tab) throws SQLException {
        var p=s.owner;
        var q=s.profile;
        if(q==null)return;
        var page=new Sheet(s);
        var job=q.persona();
        var notes=s.notes;
        String banner=s.name()+"   ·   "+job.job+"    "+notes.bond(q);
        page.row(banner,JADE);
        if(tab.startsWith("tones")||tab.startsWith("listen-")){
            var list=team.styles.list(job);
            var current=team.styles.get(s,s.style.voice());
            page.row("现在的声音    "+current.title(),AMBER);
            if(tab.startsWith("listen-")){
                var entry=team.styles.get(s,tab.substring(7));
                if(entry==null)return;
                page.row("候选    "+entry.title(),JADE);
                page.row("试听需要连上语音并开启仅收听。换声会结束本次工作，照护、守护和箱子要重新确认。",MIST);
                page.add("试听一句","demo-"+entry.key(),AMBER);
                page.add("用这个声音","timbre-"+entry.key(),JADE);
                page.add("返回音色","tones"+(list.indexOf(entry)/6),MIST);
                if(Bukkit.getPluginManager().isPluginEnabled("QidengVoice"))page.add("语音设置","voice");
                page.display(p,"听听这套声音",0,Material.NOTE_BLOCK,false);
            }else{
                int k=Integer.parseInt(tab.substring(5)),n=(list.size()+5)/6;
                if(k<0||k>=n)return;
                page.row("同声部 "+list.size()+" 种   ·   "+(k+1)+" / "+n+" 页   ·   按职业和年龄推荐",CREAM);
                page.row("先点一项试听。每份职业都单独记住你的选择。",MIST);
                for(var tone:list.subList(k*6,Math.min(list.size(),k*6+6)))
                    page.add((tone.equals(current)?"✓ ":"")+tone.age()+" · "+tone.trade(),"listen-"+tone.key(),tone.equals(current)?JADE:CREAM);
                page.add(k==0?"行装与名字":"上一页",k==0?"role":"tones"+(k-1),MIST);
                page.add(k==n-1?"回到第一页":"下一页",k==n-1?"tones0":"tones"+(k+1),MIST);
                page.add("本职默认声","listen-"+job.voice,AMBER);page.add("返回伙伴","travel",MIST);
                page.display(p,"挑选声音",0,Material.JUKEBOX,false);
            }
            return;
        }
        if(tab.startsWith("make")||tab.startsWith("recipe-")){
            if(!team.stocked(s)){p.sendMessage("伙伴行囊暂不可用。");return;}
            var book=team.craft;
            boolean table=book.table(s);
            if(tab.startsWith("recipe-")){
                String id=tab.substring(7);
                var plan=book.catalog.get(id);
                if(plan==null)return;
                page.row(plan.label()+"    ·    "+(plan.table()?"三格工作台":"可以随身做"),AMBER);
                for(var item:plan.needs().entrySet()){
                    int held=s.stock.bag.count(item.getKey());
                    page.row(Cookbook.cn(item.getKey())+"   已有 "+held+"  /  需要 "+item.getValue(),held>=item.getValue()?CREAM:MIST);
                }
                page.row(plan.table()&&!table?"到自家工作台旁再做。":"使用我的普通材料，做完收在我的行囊。",MIST);
                page.add("返回配方","make",MIST);
                if((table||!plan.table())&&plan.has(s.stock.bag))page.add("做一份","craft-"+id,JADE);
                else {
                    var jobOffer=team.workshop.offer(s,id);
                    if(jobOffer!=null){
                        if(jobOffer.needed()>0)page.row("只从指定箱补足 "+Cookbook.cn(jobOffer.ingredient())+" ×"+jobOffer.needed()+"，不够就不取。",AMBER);
                        page.add(jobOffer.needed()>0?"领料并做一份":"到工作台做一份","job-"+id,JADE);
                    }else page.add("打开行囊","bag",JADE);
                }
                page.display(p,"合成清单",1,plan.product(),false);
                return;
            }
            int section=tab.length()==4?0:Integer.parseInt(tab.substring(4));
            if(section<0||section>=5)return;
            String idea=book.suggest(s,table);
            page.row("第 "+(section+1)+" / 5 页   ·   "+(table?"工作台就绪":"随身合成")+"   ·   行囊 "+s.stock.bag.used()+" / 36",CREAM);
            page.row(idea==null?"先把原材料放在我的行囊里吧。":"按现在的材料，我建议做"+book.catalog.get(idea).label()+"。",AMBER);
            if(idea!=null)page.add("看伙伴建议","recipe-"+idea,JADE);
            page.add("打开行囊","bag");
            if(idea==null)page.add("做点什么","chats",MIST);
            var ids=new ArrayList<>(book.catalog.keySet());
            for(int i=section*8;i<section*8+8;i++){
                var plan=book.catalog.get(ids.get(i));
                page.add(plan.label(),"recipe-"+ids.get(i),plan.has(s.stock.bag)&&(!plan.table()||table)?JADE:CREAM);
            }
            page.add(section==0?"返回伙伴":"上一页",section==0?"travel":"make"+(section-1),MIST);
            page.add(section==4?"回到首页":"下一页","make"+((section+1)%5),MIST);
            page.display(p,"伙伴工坊",3,Material.CRAFTING_TABLE,false);
            return;
        }
        switch(tab){
            case "bins" -> {
                page.row("只用本人宅地内的普通单箱或木桶。我不会翻找周围的箱子。",CREAM);
                if(s.bin==null)page.row("准星对准四格内的箱子，再指定。门廊补给桶、邻居的箱子和上锁的箱子都不能选。",MIST);
                else {
                    var a=s.bin.at();
                    page.row("指定位置   "+a.getBlockX()+"  "+a.getBlockY()+"  "+a.getBlockZ()+"   ·   限本次随行",JADE);
                }
                page.row("每次搬运单独安排。卸货只送普通农产，领料每次至多八个。",AMBER);
                page.add("返回伙伴","travel",MIST);page.add(s.bin==null?"指定眼前的箱子":"重新指定","markBin",JADE);
                if(s.bin!=null){
                    page.add("农产入库","order-ship");page.add("取一份原料","request");page.add("准备一份面包","recipe-bread",JADE);page.add("撤销授权","revokeBin",AMBER);
                }
                page.display(p,"家用箱子",4,Material.BARREL,false);
            }
            case "request" -> {
                page.row("只拿所选的普通材料，一趟最多八个。",CREAM);
                page.row("只放进我的行囊。少于八个就按实际数量拿。",MIST);
                for(var kind:HomeBin.INPUTS)page.add("取"+Cookbook.cn(kind),"order-"+kind.name());
                page.add("返回仓库","bins",MIST);
                page.display(p,"想拿哪种材料",4,Material.CHEST,false);
            }
            case "chats" -> {
                page.row("靠近我，叫名字或看着我说话就好。",CREAM);
                page.row("「"+s.name()+"，附近安全吗？」",AMBER);
                page.add("打个招呼","hello");page.add("你的故事","story");
                page.add("周围安全吗","safe");page.add("谁在附近","near");
                page.add("还有吃的吗","food");page.add("还记得我吗","memory");
                if(Bukkit.getPluginManager().isPluginEnabled("QidengCommons"))page.add("私信和邀约","mail",JADE);
                if(Bukkit.getPluginManager().isPluginEnabled("QidengVoice"))page.add("语音设置","voice",JADE);
                page.add("返回伙伴","travel",MIST);
                page.display(p,"灯下说说话",0,Material.WRITABLE_BOOK,false);
            }
            case "farm" -> {
                page.row("一起站在自家菜畦边。我会寻找你七格内看得见的成熟庄稼。",CREAM);
                page.row("小麦、胡萝卜、马铃薯和甜菜。留种补苗，收成放进伙伴自己的行囊。",MIST);
                page.row("只做这一趟，最多五分钟或三十二株。离开菜畦、换身或行囊放不下就停。",AMBER);
                page.add("先不麻烦你","travel",MIST);
                if(team.duty.atHome(s))page.add("开始照料","reap",JADE);
                else if(Bukkit.getPluginManager().isPluginEnabled("QidengCommons"))page.add("查看安家指引","guide",JADE);
                page.display(p,"菜畦小帮手",4,Material.WHEAT,false);
            }
            case "diary" -> {
                String check="  ·  ";
                if(team.stocked(s))page.row("行囊 "+s.stock.bag.used()+" / 36    装备 "+s.stock.bag.gear()+" / 6    合成 "+s.stock.made+" 次",JADE);
                page.row("同行 "+q.days()+" 天"+check+"共同经历 "+notes.stamps(q)+" / 7",AMBER);
                page.row((notes.answer()>0?"✓ 说过话":"○ 初次交谈")+check+(notes.home()>0?"✓ 一起到家":"○ 一起到家")+check+
                    (q.days()>1?"✓ 隔日重逢":"○ 隔日重逢"),CREAM);
                page.row((notes.harvests()>0?"✓ 照料菜畦":"○ 照料菜畦")+check+(q.lessons()>0?"✓ 向药师拜师":"○ 向药师拜师"),CREAM);
                page.row((q.care()>0?"✓ 照顾你 "+q.care()+" 次":"○ 第一次照护")+check+
                    (notes.wards()>0?"✓ 守护 "+notes.wards()+" 次":"○ 第一次守护"),CREAM);
                page.row("收过的小麦 "+notes.wheat()+"   胡萝卜 "+notes.carrots()+"   马铃薯 "+notes.potatoes()+"   甜菜 "+notes.beets(),JADE);
                page.add("返回伙伴","travel");page.add("聊聊往事","memory",JADE);
                page.display(p,"同行手记",2,Material.BOOK,false);
            }
            case "growth" -> {
                var g=team.growth.profile(q.actor());
                boolean learned=g!=null&&g.learned();
                page.row(learned?"照护已学会   ·   法力 "+g.mana()+" / 20   ·   成长 "+g.xp():"陪我去药师身边，靠近三格、彼此看得见时点拜师。",CREAM);
                page.row("经你同意，生命不高于六成时，我会花八点法力照护你。",MIST);
                page.row("仅限本次随行，换身体或下线后重新确认。",AMBER);
                page.add("返回伙伴","travel",MIST);
                if(!learned)page.add("向药师拜师","study",JADE);
                else if(team.authorized(s))page.add("停止照护","no",AMBER);
                else page.add("同意本次照护","yes",JADE);
                int armor=team.guard.armor(s);
                page.row("近身守护   ·   护具 "+armor+" / 4   ·   "+(!s.ward?"待开启":armor==0?"缺少护具":"已开启"),JADE);
                page.row("四格内，穿戴护具时可减轻怪物近身伤害。每三十秒一次，最多四点。",MIST);
                page.add(s.ward?"停止守护":"开启本次守护",s.ward?"free":"guard",s.ward?AMBER:JADE);
                page.add("查看装备","bag");
                page.display(p,"伙伴研习",3,Material.HONEY_BOTTLE,false);
            }
            case "costume" -> {
                var g=team.styles.selected(s);
                page.row(g==null?"未选择特别行装":"已选   "+g.title(),AMBER);
                page.row(team.styles.active(s)?"选中后靠近我，就能看到新外观。":"需连接 ModernYSM 并开启居民显示。",CREAM);
                page.row("普通外观   "+CompanionStyles.LOOKS[s.style.outfit()]+"   ·   可随时恢复",MIST);
                if(g!=null&&g.credit().length()<=30)page.row(g.credit(),MIST);
                for(var opt:team.styles.choices(s))page.add(opt.title(),"dress-"+opt.digest(),opt.equals(g)?JADE:CREAM);
                page.add("恢复普通行装","dress-",AMBER);page.add("返回外观","looks",MIST);
                page.display(p,"特别行装",1,Material.AMETHYST_SHARD,false);
            }
            case "looks" -> {
                page.row("当前行装   "+team.styles.title(s),AMBER);
                page.row("挑一套行装。只改变外形，保留原来的职业和音色。",CREAM);
                page.row("换装会结束本次工作，照护、守护和家用箱需要重新确认。",MIST);
                for(var look:Persona.values())if(CompanionStyles.sex(look).equals(CompanionStyles.sex(job)))
                    page.add(CompanionStyles.LOOKS[look.ordinal()],"look-"+look.ordinal(),look.ordinal()==s.style.outfit()?JADE:CREAM);
                if(!team.styles.choices(s).isEmpty()){
                    page.add("特别行装","costume",AMBER);
                    page.add("立体衣装设置","openWardrobe",JADE);
                }
                page.add("返回行装","role",MIST);page.add("返回伙伴","travel",MIST);
                page.display(p,"挑选外观",1,Material.LEATHER_CHESTPLATE,false);
            }
            case "role" -> {
                page.row(s.character.story(job),CREAM);
                page.row(team.styles.title(s)+"    "+team.styles.get(s,s.style.voice()).title(),AMBER);
                page.row("切换职业保留小名、手记与本领。换形会结束工作、照护和箱子授权。",MIST);
                page.add("挑选外观","looks",JADE);page.add("挑选声音","tones0",JADE);
                for(var row:Persona.values())page.add(row.name+" · "+row.job,"role-"+row.ordinal(),row==job?JADE:CREAM);
                page.add("伙伴人设","character",JADE);page.add("换个小名","name",AMBER);
                page.add("返回伙伴","travel",MIST);
                page.display(p,"行装与名字",1,Material.LEATHER_BOOTS,false);
            }
            case "character" -> {
                var t=s.character;
                page.row("性格   "+t.temper().title()+"   ·   "+t.temper().style,AMBER);
                page.row("来历   "+t.story(job),CREAM);
                page.row("心愿   "+t.wish(job),JADE);
                page.add("选择性格","temper",JADE);page.add("改写来历","origin");
                page.add("写下心愿","wish");page.add("换个小名","name");
                page.add("行装与名字","role",MIST);page.add("返回伙伴","travel",MIST);
                page.display(p,"伙伴人设",1,Material.WRITABLE_BOOK,false);
            }
            case "temper" -> {
                page.row("现在是"+s.character.temper().title()+"。性格会改变闲聊和问候。",CREAM);
                for(var value:CharacterSheet.Temper.values())
                    page.add(value.title(),"tone-"+value.name(),s.character.temper()==value?JADE:CREAM);
                page.add("返回人设","character",MIST);
                page.display(p,"选择性格",1,Material.FEATHER,false);
            }
            case "origin","wish" -> {
                boolean origin=tab.equals("origin");
                String label=origin?"来历":"心愿";
                page.row(origin?"用第一人称写一句，我会在聊起过去时说给你听。":"写下想一起做的事。它会影响建议，不会自动执行。",CREAM);
                page.row("只保存在本服。请不要写真实身份和联系方式。",MIST);
                page.input(label+(origin?"  ·  最多 56 字":"  ·  最多 28 字"),
                    origin?s.character.origin():s.character.wish(),origin?56:28);
                page.add("保存"+label,origin?"setOrigin":"setWish",JADE);
                page.add("返回人设","character",MIST);
                page.add("沿用职业"+label,origin?"clearOrigin":"clearWish",AMBER);
                page.display(p,"写下"+label,1,Material.WRITABLE_BOOK,true);
            }
            case "name" -> {
                page.input("取个小名  ·  二至六个汉字",q.alias(),6);
                page.row("默认叫「"+p.getName()+"的伙伴」。改名不会换职业。",CREAM);
                page.add("返回","role",MIST);page.add("用这个小名","setName",JADE);
                page.add("恢复默认名字","original");
                page.display(p,"怎样称呼你",1,Material.NAME_TAG,true);
            }
            default -> {
                String title="我的伙伴";
                boolean active=q.enabled();
                boolean here=page.generation>0;
                var t=s.task;
                page.row((!active?"休息中":!here?"正在找落脚处":t.mode.label)+"   ·   第 "+q.days()+" 天   ·   手记 "+notes.stamps(q)+" / 7",AMBER);
                page.row(!active?"等你准备好了，再一起走。":t.mode==CompanionDuty.Mode.WAIT?"我在原地等你，随时可以叫我跟上。":
                    t.mode==CompanionDuty.Mode.FIELD?"我在照看庄稼。已经收了 "+t.count+" 株，收成在我的行囊里。":
                    team.duty.atHome(s)?"要一起收菜吗？我会记得留种。":s.character.greeting(job,q.days()>1),CREAM);
                if(here){
                    page.add("说说话","chats",JADE);
                    if(team.stocked(s))page.add("行囊与装备","bag",AMBER);
                    page.add(t.mode!=CompanionDuty.Mode.FOLLOW?"跟我走":"在这里等",t.mode!=CompanionDuty.Mode.FOLLOW?"follow":"wait");
                    if(t.mode==CompanionDuty.Mode.FIELD)page.add("停止农活","stop",AMBER);
                    else page.add("照料菜畦","farm");
                    page.add("研习与照护","growth");
                    if(team.stocked(s)){page.add("伙伴工坊","make");page.add("家用箱子","bins");}
                }
                page.add("同行手记","diary",AMBER);
                page.add("行装与名字","role");
                if(active)page.add("叫到身边","follow");
                page.add(active?"暂停随行":"恢复随行",active?"off":"on",active?MIST:JADE);
                if(Bukkit.getPluginManager().isPluginEnabled("QidengCommons"))page.add("行旅手册","more",MIST);
                page.add("合上手册","close",MIST);
                page.display(p,title,0,Material.LANTERN,false);
            }
        }
    }
}
