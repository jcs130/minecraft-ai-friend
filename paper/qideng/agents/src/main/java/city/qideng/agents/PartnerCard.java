package city.qideng.agents;

import city.qideng.ui.Glaze;
import city.qideng.ui.Desk;
import city.qideng.ui.Traveller;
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
    private static int symbol(String action){
        if(action.matches("tones.*|voice|demo-.*|listen-.*|timbre-.*"))return 16;
        if(action.matches("role-.*|look.*|costume.*|dress-.*|try-.*|model-.*|fit-.*|openWardrobe|useSet-.*|setPicker.*|previewSet-.*"))return 7;
        if(action.matches("make.*|recipe-.*|craft-.*|job-.*"))return 11;
        if(action.matches("set.*|clear.*|yes|study|wear-.*"))return 15;
        if(action.matches("tone-.*|temper|origin|wish|name"))return 8;
        return switch(action){
            case "bag","offhand"->0;
            case "equip","autoDress"->7;
            case "follow","on"->1;
            case "wait"->2;
            case "work"->3;
            case "chats","hello","heart","mail","advice","sendWords","askPlan","askWish"->4;
            case "farm","reap"->5;
            case "growth","guard","safe"->6;
            case "role"->7;
            case "character","studio","manner","greet"->8;
            case "diary","memory","story"->9;
            case "near","more"->10;
            case "guide"->12;
            case "travel","return","back"->13;
            case "close","off","stop","free","no"->14;
            case "food","care"->17;
            case "bins","request","markBin","revokeBin"->18;
            default->19;
        };
    }
    private static int accent(int symbol,TextColor color){
        if(symbol==14)return 4;
        if(symbol==13||MIST.equals(color))return 0;
        if(symbol==0||symbol==11||symbol==18||AMBER.equals(color))return 2;
        if(symbol==7||symbol==8||symbol==16)return 3;
        if(symbol==4||symbol==9||symbol==6)return 5;
        return 1;
    }
    private final class Sheet {
        final boolean rich;
        Component special;
        final UUID user,key;
        String prompt="取个小名  ·  二至六个汉字", initial="";
        int limit=6;
        void input(String label,String value,int size){prompt=label;initial=value;limit=size;}
        final String actor;
        final long generation,revision,stock;
        final List<ActionButton> keys=new ArrayList<>();
        final List<Component> lines=new ArrayList<>();
        Sheet(Seat s){
            s.panels++;
            rich=Traveller.loaded(s.owner);
            key=s.window=UUID.randomUUID();user=s.owner.getUniqueId();
            actor=s.profile==null?null:s.profile.actor();generation=team.generation(s.owner,s.body);revision=s.revision;
            stock=team.stocked(s)?s.stock.rev:-1;
        }
        void row(String value,TextColor color){lines.add(line(value,color));}
        void add(String text,String choice){add(text,choice,CREAM);}
        void add(String text,String choice,TextColor color){
            var click=DialogAction.customClick((result,viewer)->{
                if(!(viewer instanceof Player p)||!team.plugin.isEnabled()||!user.equals(p.getUniqueId()))return;
                String typed=switch(choice){
                    case "setName","setOrigin","setWish","sendWords","saveGreet","saveManner"->result.getText("words");
                    default->null;
                };
                Bukkit.getScheduler().runTask(team.plugin,()->{
                    if(!Partners.eligible(p))return;
                    var s=team.onboardSeat(p);
                    if(s==null||!key.equals(s.window))return;
                    s.window=null;
                    if(!Objects.equals(actor,s.profile==null?null:s.profile.actor())||generation!=team.generation(p,s.body)||revision!=s.revision){
                        p.sendMessage("伙伴的情况有变化，重新打开手册看看吧。");return;
                    }
                    if((choice.equals("autoDress")||choice.startsWith("craft-")||choice.startsWith("order-")||choice.startsWith("job-"))&&(!team.stocked(s)||s.stock.rev!=stock)){
                        p.sendMessage("行囊已经变了，重新确认一次吧。");return;
                    }
                    try{choose(s,choice,typed);}
                    catch(Exception ex){team.fault(p,ex);p.sendMessage("没能确认刚才的操作，请先核对伙伴手册。");}
                });
            },ClickCallback.Options.builder().uses(1).lifetime(Duration.ofSeconds(75)).build());
            int icon=symbol(choice);
            int portrait=choice.startsWith("model-")?team.models.portrait(choice.substring(6)):choice.equals("studio")?8:-1;
            var label=rich?Traveller.button(text,accent(icon,color),icon,portrait):line(text,color);
            keys.add(ActionButton.create(label,null,rich?148:139,click));
        }
        void display(Player p,String title,int art,Material icon,boolean name){
            var card=rich?(special!=null?special:Glaze.body(art,title,lines)):null;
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
                team.models.character(s,next);
                s.revision++;
                p.sendMessage("已记住这份人设。名字、职业和行囊都保留了。");
            }
            show(s,"character");return;
        }
        switch(op){
            case "close" -> {return;}
            case "saveGreet","saveManner","defaultGreet","defaultManner" -> {
                boolean greeting=op.endsWith("Greet");
                String value=op.startsWith("default")?"":CharacterSheet.clean(typed,greeting?28:36);
                if(value==null||op.startsWith("save")&&value.isBlank()){
                    p.sendMessage("写一句简短的描述，避开私人信息、口令、链接和指令。");
                    show(s,greeting?"greet":"manner");return;
                }
                team.models.lines(s,new ModelRoles.Lines(greeting?value:s.lines.greeting(),greeting?s.lines.manner():value));
                show(s,"studio");return;
            }
            case "selfStudio" -> {team.models.adopt(s,"");show(s,"studio");return;}
            case "male","female" -> {team.styles.changeBase(s,op.equals("male"));show(s,"studio");return;}
            case "sendWords","askPlan","askWish" -> {
                String words=switch(op){
                    case "askPlan"->"今天一起做点什么，你有什么建议？";
                    case "askWish"->"你的心愿是什么？";
                    default->typed;
                };
                if(!team.counsel.ask(s,words,true,Runnable::run,null)){
                    p.sendMessage("靠近伙伴，等上一句说完再聊吧。");
                    show(s,"heart");
                }
                return;
            }
            case "clearLikes" -> {
                team.book.interests(s.profile.actor(),"");
                s.interests="";s.advice=null;s.exchange++;
                show(s,"likes");return;
            }
            case "restoreSelf" -> {team.models.adopt(s,"");show(s,"role");return;}
            case "openWardrobe" -> {p.performCommand("qidengwardrobe:ysm");return;}
            case "more" -> {p.performCommand("qidengcommons:menu");return;}
            case "markBin" -> {team.bins.bind(s);return;}
            case "revokeBin" -> {team.bins.revoke(s);CompanionDuty.message(s,"已经撤销本次箱子授权。");return;}
            case "order-ship" -> {team.bins.order(s,true,null);return;}
            case "bag" -> {team.luggage.open(s);return;}
            case "equip" -> {team.luggage.open(s,Luggage.Use.EQUIP);return;}
            case "offhand" -> {team.luggage.open(s,Luggage.Use.OFFHAND);return;}
            case "autoDress" -> {team.luggage.autoDress(s);return;}
            case "invite" -> {team.active(s,true);show(s,"travel");return;}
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
                if(op.startsWith("useSet-")){
                    team.models.adopt(s,op.substring(7));show(s,"role");return;
                }
                if(op.startsWith("fit-")){
                    team.styles.tryOn(s,op.substring(4));return;
                }
                if(op.startsWith("dress-")){
                    s.fitting=null;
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
                if(op.startsWith("role-"))team.customize(s,Integer.parseInt(op.substring(5)),s.alias());
                else {show(s,op);return;}
            }
        }
        show(s,"travel");
    }
    void show(Seat s,String tab) throws SQLException {
        var p=s.owner;
        var q=s.profile;
        if(q==null){
            if(!tab.equals("travel"))return;
            var invite=new Sheet(s);
            invite.row("邀请一位伙伴与你同行。",JADE);
            invite.row("伙伴有自己的行囊和装备。你离线时，伙伴也会休息。",CREAM);
            invite.add("邀请一位伙伴","invite",JADE);
            invite.add("稍后再说","close",MIST);
            invite.display(p,"一路同行",0,Material.LANTERN,false);
            return;
        }
        var page=new Sheet(s);
        var job=q.persona();
        var notes=s.notes;
        String banner=s.name()+"   ·   "+job.job+"    "+notes.bond(q);
        page.row(banner,JADE);
        if(tab.startsWith("previewSet-")){
            String id=tab.substring("previewSet-".length());
            var item=team.models.read(s,id);
            if(item==null)return;
            page.row(item.name(s)+"   ·   "+item.sheet().temper().title()+"   ·   "+team.styles.describe(item),AMBER);
            page.row("来历   "+item.sheet().story(job),CREAM);
            page.row("心愿   "+item.sheet().wish(job),JADE);
            page.row("换上这套会一起采用名字、人设和声音。职业、本领和行囊保留，临时授权结束。",MIST);
            if(item.equals(s.link))page.add("修改这套人设","character",JADE);
            else page.add("整套采用","useSet-"+id,JADE);
            if(s.link!=null)page.add("恢复原设定","restoreSelf",AMBER);
            page.add("返回搭配","setPicker",MIST);page.add("返回伙伴","travel",MIST);
            page.display(p,"整套人设",1,Material.WRITABLE_BOOK,false);return;
        }
        if(tab.startsWith("model-")){
            String digest=tab.substring(6);
            var garment=team.styles.find(s,digest);
            if(garment==null)return;
            boolean same=garment.equals(team.styles.selected(s));
            boolean active=team.styles.active(s);
            page.row(garment.title()+"   ·   "+garment.sex()+(same?"   ·   已穿戴":""),AMBER);
            page.row(garment.credit(),MIST);
            var link=team.models.read(s,digest);
            if(link==null)return;
            page.row(link.name(s)+"   ·   "+link.sheet().temper().title()+"   ·   "+team.styles.describe(link),JADE);
            String story=team.models.story(link,job);
            page.row("来历   "+story,CREAM);
            page.row("心愿   "+link.sheet().wish(job),CREAM);
            page.row("整套采用会同步名字、人设和声音。职业和行囊保留，临时授权结束。",MIST);
            if(!active){
                page.row("开启立体衣装和居民显示后可试穿。普通客户端显示配套行装。",MIST);
                page.add("立体衣装设置","openWardrobe");
            }else if(!same)page.add("试穿 12 秒","fit-"+digest,AMBER);
            if(!link.equals(s.link))page.add("整套采用","useSet-"+digest,JADE);
            else page.add("修改这套人设","character",JADE);
            if(s.link!=null)page.add("恢复原设定","restoreSelf",AMBER);
            else if(active&&!same&&team.styles.fits(s,garment))page.add("穿上这套 · 仅外观","dress-"+digest,CREAM);
            int index=team.styles.choices(s).indexOf(garment);
            page.add("返回特别行装","costume"+Math.max(0,index)/8,MIST);
            page.add("返回伙伴","travel",MIST);
            if(page.rich&&team.models.portrait(digest)>=0){
                var header=Traveller.profile(link.look(),team.models.portrait(digest),link.name(s)+"   ·   "+link.sheet().temper().title(),
                    Desk.clip(team.styles.describe(link),175),Desk.clip(garment.title()+"   ·   "+(same?"已穿戴":active?"可以试穿":"普通行装"),175),
                    "整套采用会同步人设与声音","保留职业和行囊，结束临时授权");
                page.special=Traveller.biography(header,story,link.sheet().wish(job),garment.credit());
            }
            page.display(p,"立体试衣间",3,Material.ARMOR_STAND,false);return;
        }
        if(tab.startsWith("try-")){
            int i=Integer.parseInt(tab.substring(4));
            if(i<0||i>=Persona.values().length||!CompanionStyles.sex(s.visual()).equals(CompanionStyles.sex(Persona.values()[i])))return;
            String[] palettes={"蜜金与靛青","番茄红与奶油黄","湖绿与新芽","藤紫与浅粉","岩灰与红铜","深松与溪蓝"};
            String[] motifs={"斗篷里藏着一条引路金线","围裙上绣着半枝麦穗","香囊里留了放薄荷的位置",
                "羽毛笔上系着藤色丝带","铜扣来自修旧桥的齿轮","披风背后绣着溪水的纹路"};
            boolean same=s.style.outfit()==i&&s.style.model().isEmpty();
            String title=CompanionStyles.LOOKS[i]+(same?"   ·   正在穿":"   ·   试穿中");
            page.special=Traveller.tryOn(i,title,palettes[i],motifs[i],"正面与背面   ·   只看不保存","确认后结束工作和临时授权");
            page.row(title,AMBER);page.row(palettes[i]+"   ·   "+motifs[i],CREAM);
            page.row("预览不会换装。确认后将结束工作、照护和箱子授权。",MIST);
            int start=i>=4?4:0,n=i>=4?2:4;
            page.add("上一套","try-"+(start+Math.floorMod(i-start-1,n)),MIST);
            page.add("下一套","try-"+(start+(i-start+1)%n),MIST);
            if(s.link==null&&!same)page.add("穿上这套 · 仅外观","look-"+i,JADE);
            else if(same)page.add("正在穿","looks",JADE);
            page.add("查看整套人设","previewSet-base"+i,AMBER);
            page.add("返回挑选","looks",MIST);
            page.display(p,"试穿行装",1,Material.LEATHER_CHESTPLATE,false);return;
        }
        if(tab.startsWith("tones")||tab.startsWith("listen-")){
            // A cosmetic-only fitting must not replace the working role's recommendations.
            var reference=s.link==null&&CompanionStyles.sex(job).equals(CompanionStyles.sex(s.visual()))?job:s.visual();
            var list=team.styles.list(reference);
            var current=team.styles.get(s,s.style.voice());
            page.row("现在的声音    "+current.label(job),AMBER);
            if(tab.startsWith("listen-")){
                var entry=team.styles.get(s,tab.substring(7));
                if(entry==null)return;
                page.row("候选    "+entry.label(job),JADE);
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
                page.row(s.link!=null?"先点一项试听。只改当前预设的声音。":"先点一项试听。每份职业都单独记住你的选择。",MIST);
                for(var tone:list.subList(k*6,Math.min(list.size(),k*6+6)))
                    page.add((tone.equals(current)?"✓ ":"")+tone.age()+" · "+tone.trade(),"listen-"+tone.key(),tone.equals(current)?JADE:CREAM);
                page.add(k==0?"行装与名字":"上一页",k==0?"role":"tones"+(k-1),MIST);
                page.add(k==n-1?"回到第一页":"下一页",k==n-1?"tones0":"tones"+(k+1),MIST);
                boolean sameVoice=team.styles.matches(job,s.visual().voice)&&team.styles.matches(s.visual(),job.voice);
                page.add(sameVoice?"本职默认声":"当前搭配默认声","listen-"+(sameVoice?job:s.visual()).voice,AMBER);page.add("返回伙伴","travel",MIST);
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
        if(tab.matches("(?:costume|setPicker)[0-9]?")){
            boolean preset=tab.startsWith("setPicker");
            String root=preset?"setPicker":"costume";
            int section=tab.equals(root)?0:Integer.parseInt(tab.substring(root.length()));
            var items=team.styles.choices(s);
            var g=team.styles.selected(s);
            int count=preset?items.size()+Persona.values().length:items.size();
            int pages=Math.max(1,(count+7)/8);
            if(section>=pages)section=0;
            if(preset){
                page.row(s.link==null?"现在使用原设定":"现在跟随模型   ·   "+s.name(),AMBER);
                page.row("逐套查看名字、性格、心愿和声音。整套采用后仍能自行修改。",CREAM);
                page.row("切换保留职业与行囊。恢复原设定可找回原来的小名和人设。",MIST);
            }else{
                page.row(g==null?"未选择特别行装":"已选   "+g.title(),AMBER);
                page.row(team.styles.active(s)?"先选一套，靠近我就能试穿。":"需连接 ModernYSM 并开启居民显示。",CREAM);
                page.row("普通外观   "+CompanionStyles.LOOKS[s.style.outfit()]+"   ·   可随时恢复",MIST);
            }
            for(int n=section*8;n<Math.min(count,section*8+8);n++){
                if(n>=items.size()){
                    int look=n-items.size();
                    page.add(CompanionStyles.LOOKS[look],"previewSet-base"+look);
                }else{
                    var item=items.get(n);
                    page.add(item.title(),"model-"+item.digest(),item.equals(g)?AMBER:preset?JADE:CREAM);
                }
            }
            if(section>0)page.add("上一页",root+(section-1),MIST);
            if(section+1<pages)page.add("下一页",root+(section+1),JADE);
            if(s.link!=null)page.add("恢复原设定","restoreSelf",AMBER);
            else if(!preset)page.add("恢复普通行装","dress-",AMBER);
            if(preset){
                page.add("自由定制","studio",JADE);page.add("返回伙伴","travel",MIST);
            }else page.add("返回外观","looks",MIST);
            page.display(p,(preset?"模型与人设":"特别行装")+(pages>1?"   "+(section+1)+" / "+pages:""),
                1,preset?Material.NAME_TAG:Material.AMETHYST_SHARD,false);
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
            case "heart" -> {
                page.input("悄悄话  ·  只说给我的伙伴听","",80);
                page.row("想聊今天的心情，还是一起商量接下来做什么？",CREAM);
                page.row("说“我喜欢樱花”，我会把樱花记在喜好里。",JADE);
                page.row("本机应答，建议要你点头才会开始。请勿输入隐私。",MIST);
                page.add("说给你听","sendWords",JADE);
                page.add("今天做什么","askPlan");
                page.add("你的心愿","askWish");
                page.add("我的喜好","likes");
                page.add("返回说说话","chats",MIST);page.add("合上手册","close",MIST);
                page.display(p,"灯下悄悄话",3,Material.FEATHER,true);
            }
            case "likes" -> {
                page.row("我记得的喜好",AMBER);
                page.row(s.interests.isBlank()?"还没记下什么。":s.interests,JADE);
                page.row("只记你提过的常用词。说“我不喜欢樱花”就能删掉这一样。",CREAM);
                page.row("清除不影响伙伴的设定、共同经历和聊天记录。",MIST);
                page.add("返回悄悄话","heart",MIST);
                if(!s.interests.isEmpty())page.add("清除喜好","forget",AMBER);
                page.display(p,"我的喜好",2,Material.WRITABLE_BOOK,false);
            }
            case "forget" -> {
                page.row("要忘记这页里所有喜好吗？",AMBER);
                page.row(s.interests,CREAM);
                page.add("先留着","likes");page.add("确定清除","clearLikes",AMBER);
                page.display(p,"忘记喜好",2,Material.PAPER,false);
            }
            case "advice" -> {
                var plan=s.advice;
                if(plan==null){show(s,"heart");return;}
                page.row(plan.line(),CREAM);
                String wish=s.character.wish(job);
                if(plan.line().contains(wish)||plan.subject().equals("心愿"))
                    page.row("已同行 "+q.days()+" 天   ·   手记 "+s.notes.stamps(q)+" / 7   ·   "+notes.bond(q),JADE);
                else if(!s.interests.isEmpty()&&plan.subject().equals("聊聊"))
                    page.row("我的喜好   "+Desk.clip(s.interests,205),JADE);
                else page.row("心愿   "+wish,JADE);
                page.row(plan.subject().equals("聊聊")?"还想说什么？我在听。":"等你选好再动手。",MIST);
                page.add(plan.button(),plan.next(),JADE);
                if(!plan.next().equals("heart"))page.add("接着聊","heart");
                page.add("返回伙伴","travel",MIST);page.add("合上手册","close",MIST);
                page.display(p,"伙伴的回答",3,Material.LANTERN,false);
            }
            case "chats" -> {
                page.row("靠近我，叫名字或看着我说话就好。",CREAM);
                page.row("「"+s.name()+"，附近安全吗？」",AMBER);
                page.add("悄悄话","heart",JADE);page.add("今天做什么","askPlan",JADE);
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
            case "studio" -> {
                boolean linked=s.link!=null;
                page.row(linked?"只修改当前预设，其他搭配独立保存。":"独立搭配   ·   名字和个性不跟随换装",AMBER);
                page.row(s.character.temper().title()+"   ·   "+(s.lines.manner().isEmpty()?s.character.temper().style:s.lines.manner()),JADE);
                page.row("见面语   "+team.models.greeting(s,false),CREAM);
                page.row(team.styles.title(s)+"   ·   "+team.styles.get(s,s.style.voice()).title(),MIST);
                page.add("换个小名","name",AMBER);page.add("选择性格","temper");
                page.add("改写来历","origin");page.add("写下心愿","wish");
                page.add("见面语","greet",JADE);page.add("说话习惯","manner",JADE);
                page.add("挑选声音","tones0",JADE);
                if(linked)page.add("恢复独立搭配","selfStudio",AMBER);
                else page.add("挑选外观","looks",JADE);
                page.add("职业与行装","role");
                if(!linked)page.add("切换男女搭配","pairing");
                else page.add("预设伙伴","setPicker");
                page.add("伙伴人设","character",MIST);page.add("返回伙伴","travel",MIST);
                page.display(p,"自由定制",1,Material.WRITABLE_BOOK,false);
            }
            case "pairing" -> {
                boolean male=CompanionStyles.sex(s.visual()).equals("男");
                page.row("这份独立人设正在用"+(male?"男":"女")+"声。",AMBER);
                page.row("改用另一组会先恢复对应的普通衣装和声音。职业、手记和已写的人设都保留。",CREAM);
                page.row("会结束当前工作、照护和本次家用箱授权。",MIST);
                if(s.link==null)page.add(male?"换成女声搭配":"换成男声搭配",male?"female":"male",JADE);
                page.add("返回定制","studio",MIST);page.display(p,"切换男女搭配",1,Material.LEATHER_BOOTS,false);
            }
            case "greet","manner" -> {
                boolean greeting=tab.equals("greet");
                String title=greeting?"见面语":"说话习惯";
                int max=greeting?28:36;
                page.row(greeting?"写下你想听到的一句问候，见面和打招呼时我会说。":"写一句语气和性格描述，会用于本机自由对话。",CREAM);
                page.row(greeting?"比如「你来啦，今天也一起看落日吧。」":"比如「外冷内热，习惯先听人说完，偶尔说冷笑话」。",JADE);
                page.row("别写真实身份或联系方式。人设不会授予操作权限。",MIST);
                page.input(title+"  ·  最多 "+max+" 字",greeting?s.lines.greeting():s.lines.manner(),max);
                page.add("保存"+title,greeting?"saveGreet":"saveManner",JADE);
                page.add("返回定制","studio",MIST);page.add("沿用原文",greeting?"defaultGreet":"defaultManner");
                page.display(p,"写下"+title,1,Material.WRITABLE_BOOK,true);
            }
            case "looks" -> {
                int outfit=s.style.outfit();
                String current=CompanionStyles.LOOKS[outfit];
                page.special=Traveller.tryOn(outfit,current+"   ·   普通行装",job.job+"   ·   "+s.character.temper().title,
                    "当前显示   "+team.styles.title(s),"挑一套看正面与背面","试穿保留现有职业和音色");
                page.row("当前行装   "+team.styles.title(s),AMBER);
                page.row("可以只换外观，也可以在「模型与人设」中采用配套名字和声音。",CREAM);
                page.row("换装会结束本次工作，照护、守护和家用箱需要重新确认。",MIST);
                for(var look:Persona.values())if(CompanionStyles.sex(look).equals(CompanionStyles.sex(s.visual())))
                    page.add(CompanionStyles.LOOKS[look.ordinal()],"try-"+look.ordinal(),look.ordinal()==s.style.outfit()?JADE:CREAM);
                if(!team.styles.choices(s).isEmpty()){
                    page.add("特别行装","costume",AMBER);
                    page.add("立体衣装设置","openWardrobe",JADE);
                }
                page.add("模型与人设","setPicker",JADE);
                page.add("返回行装","role",MIST);page.add("返回伙伴","travel",MIST);
                page.display(p,"挑选外观",1,Material.LEATHER_CHESTPLATE,false);
            }
            case "role" -> {
                page.row(team.models.story(s),CREAM);
                page.row(team.styles.title(s)+"    "+team.styles.get(s,s.style.voice()).label(job),AMBER);
                page.row("切换职业保留小名、手记与本领。换形会结束工作、照护和箱子授权。",MIST);
                page.add("模型与人设","setPicker",AMBER);
                if(s.link!=null)page.add("恢复原设定","restoreSelf",JADE);
                page.add("挑选外观","looks",JADE);page.add("挑选声音","tones0",JADE);
                for(var row:Persona.values())page.add((row==job?"✓ ":"")+row.job,"role-"+row.ordinal(),row==job?JADE:CREAM);
                page.add("伙伴人设","character",JADE);page.add("换个小名","name",AMBER);
                page.add("返回伙伴","travel",MIST);
                page.display(p,"行装与名字",1,Material.LEATHER_BOOTS,false);
            }
            case "character" -> {
                var t=s.character;
                if(s.link!=null)page.row("跟随模型   ·   修改只保存在这套人设里",MIST);
                page.row("性格   "+t.temper().title()+"   ·   "+t.temper().style,AMBER);
                page.row("来历   "+team.models.story(s),CREAM);
                page.row("心愿   "+t.wish(job),JADE);
                page.add("选择性格","temper",JADE);page.add("改写来历","origin");
                page.add("写下心愿","wish");page.add("换个小名","name");
                page.add("模型与人设","setPicker",AMBER);
                if(s.link!=null)page.add("恢复原设定","restoreSelf",JADE);
                page.add("自由定制","studio",JADE);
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
                page.input("取个小名  ·  二至六个汉字",s.alias(),6);
                page.row("默认叫「"+p.getName()+"的伙伴」。改名不会换职业。",CREAM);
                page.add("返回","role",MIST);page.add("用这个小名","setName",JADE);
                page.add("恢复默认名字","original");
                page.display(p,"怎样称呼你",1,Material.NAME_TAG,true);
            }
            case "work" -> {
                String active=s.task.mode.label;
                String tip=switch(s.task.mode){
                    case FOLLOW -> "赶路时我会跟上你，走散了就叫我。";
                    case WAIT -> "我会留在这里，等你叫我出发。";
                    case FIELD -> "这次收了 "+s.task.count+" 株，收成都在我的行囊。";
                    case STORE -> "我正去家用箱，凭这次的许可取放。";
                    case WORK -> "我在准备材料，做好的物品由我保管。";
                };
                page.row("现在   "+active,AMBER);
                page.row(tip,CREAM);
                page.row("收菜、领料和制作会先打开确认页。",MIST);
                page.add("跟我走","follow",JADE);
                page.add("在这里等","wait");
                page.add("照料菜畦","farm",JADE);
                if(team.stocked(s)){
                    page.add("伙伴工坊","make",AMBER);
                    page.add("家用箱子","bins");
                    page.add("行囊与装备","bag");
                    page.add("选择穿戴物品","equip");
                    page.add("选择副手物品","offhand");
                    page.add("自行换装","autoDress",JADE);
                }
                page.add("研习与照护","growth");
                page.add("返回伙伴","travel",MIST);
                page.display(p,"工作模式",2,Material.COMPASS,false);
            }
            default -> {
                boolean active=q.enabled();
                boolean here=page.generation>0;
                var t=s.task;
                String state=!active?"休息中":!here?"正在找落脚处":t.mode.label;
                String supplies=team.stocked(s)?"行囊 "+s.stock.bag.used()+" / 36":"行囊暂不可用";
                String line=active&&here?switch(t.mode){
                    case WAIT->"我在这里等你，想走就叫我。";
                    case FIELD->"收好 "+t.count+" 株啦，都在我的行囊里。";
                    case STORE->"正往家用箱去，稍等我一下。";
                    case WORK->"材料备好，我就去工作台。";
                    default->team.duty.atHome(s)?"要一起收菜吗？我会留种补苗。":team.models.greeting(s,q.days()>1);
                }:"等你准备好了，再一起走。";
                String stats="第 "+q.days()+" 天   ·   手记 "+notes.stamps(q)+" / 7";
                String hint=here?"叫我“伙伴”   ·   潜行右键开行囊":"恢复随行后，我会回到你身边";
                page.special=Traveller.profile(s.style.outfit(),team.models.portrait(s),s.name(),
                    job.job+"   ·   "+s.character.temper().title()+"   ·   "+notes.bond(q),
                    state+"    "+supplies+"    手记 "+notes.stamps(q)+"/7",
                    Desk.clip(line,173),hint);
                page.row(state+"   ·   "+stats,AMBER);
                page.row(supplies+"   ·   "+s.character.temper().title(),JADE);
                page.row(line,CREAM);
                page.row(hint,MIST);
                if(here){
                    page.add("工作模式","work",JADE);
                    if(team.stocked(s))page.add("行囊与装备","bag",AMBER);
                    switch(t.mode){
                        case FIELD->page.add("停止农活","stop",AMBER);
                        case WORK,STORE->page.add("停下并跟上","stop",AMBER);
                        case WAIT->page.add("跟我走","follow",JADE);
                        default->page.add("在这里等","wait");
                    }
                    page.add("说说话","chats",JADE);
                    page.add("研习与照护","growth");
                }else if(active)page.add("叫到身边","follow",JADE);
                page.add("同行手记","diary");
                page.add("伙伴人设","character",JADE);
                page.add("行装与名字","role");
                page.add("预设伙伴","setPicker",AMBER);page.add("自由定制","studio",JADE);
                page.add(active?"暂停随行":"恢复随行",active?"off":"on",active?MIST:JADE);
                page.add("合上手册","close",MIST);
                page.display(p,"我的伙伴",0,Material.LANTERN,false);
            }
        }
    }
}
