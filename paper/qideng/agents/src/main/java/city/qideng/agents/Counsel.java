package city.qideng.agents;

import java.sql.SQLException;
import java.util.*;
import java.util.function.Consumer;
import java.util.function.Predicate;
import org.bukkit.Bukkit;
import org.bukkit.Material;
import static city.qideng.agents.Partners.Seat;

/** A private conversation may suggest a read-only screen, never a click or a permission. */
final class Counsel {
    record Advice(String subject,String line,String next,String button){}
    private record Memory(String next,String recall,boolean mentioned) {}
    private record Prompt(String job,String manner,String origin,String wish,String words,String likes,
                          String situation,List<String> suggestions){}
    private record Result(String subject,String line){}
    private static final class Bridge {
        static city.qideng.commons.Correspondents.CompanionMind mind(){
            var reg=Bukkit.getServicesManager().getRegistration(city.qideng.commons.Correspondents.CompanionMind.class);
            return reg!=null&&reg.getPlugin().isEnabled()&&reg.getPlugin()==Bukkit.getPluginManager()
                .getPlugin("QidengSociety")?reg.getProvider():null;
        }
        static Memory update(Seat s,String words){
            var m=mind();
            if(m==null)return new Memory(s.interests,null,false);
            var pref=m.preferences(s.interests,words);
            return new Memory(pref.next(),pref.known(),pref.mentioned());
        }
        static boolean consider(Prompt x,Consumer<Result> finish){
            var m=mind();if(m==null)return false;
            var input=new city.qideng.commons.Correspondents.CompanionMind.Prompt(x.job,x.manner,x.origin,x.wish,
                x.words,x.likes,x.situation,x.suggestions);
            return m.consider(input,out->finish.accept(out==null?null:new Result(out.suggestion(),out.sentence())));
        }
    }
    final Partners team;
    Counsel(Partners t){team=t;}
    private static boolean connected(){
        var pm=Bukkit.getPluginManager();
        return pm.isPluginEnabled("QidengCommons")&&pm.isPluginEnabled("QidengSociety");
    }
    static boolean personal(String words){
        return words.matches(".*(我.{0,4}(喜欢|偏爱|爱吃|爱喝)|心愿|梦想|商量|聊聊天|想聊聊|谈谈心|悄悄话|建议|主意|打算|一起做点|想干嘛|有什么想法|聊会天|心里话|今天(一起)?做(点)?什么|接下来做什么|你有什么计划|一起干点什么|我爱种地|我爱钓鱼).*");
    }
    static boolean openEnded(String words){
        return personal(words)||words.matches(".*(你觉得|你想|怎么想|你会|心情|陪我聊|难过|开心|怎么办|对吗|好不好|怎么样|呢[？?]?|[？?])$");
    }
    private static boolean close(Partners team,Seat s,long gen){
        return gen>0&&team.plugin.isEnabled()&&Partners.eligible(s.owner)&&team.onboardSeat(s.owner)==s
            &&team.generation(s.owner,s.body)==gen&&Scene.visible(s.owner,s.body,8)&&s.body.hasLineOfSight(s.owner);
    }
    private static Advice advise(Result result,String recipe){
        String line=result.line();
        return switch(result.subject()){
            case "菜畦"->new Advice("菜畦",line,"farm","去看看菜畦");
            case "制作"->new Advice("制作",line,recipe==null?"make":"recipe-"+recipe,"核对配方");
            case "手记"->new Advice("手记",line,"diary","翻看手记");
            case "行囊"->new Advice("行囊",line,"bag","一起整理");
            case "心愿"->new Advice("心愿",line,"character","看看心愿");
            case "研习"->new Advice("研习",line,"growth","查看本领");
            case "安家"->new Advice("安家",line,"guide","安家指引");
            default->new Advice("聊聊",line,"heart","接着聊");
        };
    }
    private static Result script(Seat s,Prompt x,String recipe,Memory memory){
        if(memory.recall!=null)return new Result("聊聊",memory.recall.isEmpty()?
            "这件事你还没跟我说过。告诉我，你喜欢什么？":"我还记得，你喜欢"+memory.recall+"。");
        if(memory.mentioned){
            String removed=String.join("、",Arrays.stream(s.interests.split("、"))
                .filter(word->!word.isBlank()&&!Arrays.asList(memory.next.split("、")).contains(word)).toList());
            if(x.words.matches(".*(不再喜欢|不喜欢|不爱).*"))
                return new Result("聊聊",removed.isEmpty()?"好，那就不记这一样啦。":"好，我不再把"+removed+"算作你的喜好了。");
            String named=String.join("、",Arrays.stream(memory.next.split("、"))
                .filter(term->!term.isBlank()&&x.words.contains(term)).toList());
            return new Result("聊聊",named.isBlank()?"嗯，下回就照你的新喜好来。":"原来你喜欢"+named+"呀。我会记得的。");
        }
        if(x.words.matches(".*(心愿|梦想|你的愿望|想干嘛).*"))return new Result("心愿",x.wish);
        if(x.words.matches(".*(难过|伤心|不开心|失落|心情不好|烦恼|好累|太累).*"))
            return new Result("聊聊","在这儿歇会儿吧。走不走都行，我陪你。");
        if(x.words.matches(".*(商量|打算|建议|主意|接下来|做点|想法|计划|一起做).*")){
            if(recipe!=null)return new Result("制作","我带的材料够做"+recipe+"。想一起看看做法吗？");
            if(x.suggestions.contains("菜畦"))return new Result("菜畦","既然到家了，我们去田边看看，有成熟的就收一点？");
            return new Result("心愿",x.wish+" 你呢？");
        }
        return new Result("聊聊",switch(s.character.temper()){
            case BRIEF->"我在听。慢慢说。";
            case WITTY->"今天我只带了两只耳朵，刚好都借给你！";
            case STEADY->"一件一件说吧。最挂心的是哪一件？";
            case CURIOUS->"后来呢？我还想多听一点。";
            case KIND->"不用急，想说的我都愿意听。";
            case SUNNY->"还想听你讲讲今天路上的新鲜事！";
            default->"我就在你身边。你愿意的话，再说说吧。";
        });
    }

    boolean ask(Seat s,String text,boolean panel,Consumer<Runnable> resume,Predicate<String> letter)throws SQLException {
        long gen=team.generation(s.owner,s.body);
        if(text==null||!close(team,s,gen))return false;
        String words=CharacterSheet.clean(text,80);
        if(words==null||words.isBlank()){
            if(letter==null)s.owner.sendMessage("悄悄话写短一点，别带密码、链接或联络方式。");
            return false;
        }
        long now=System.currentTimeMillis();
        if(now<s.nextQuestion)return false;
        var q=s.profile;
        var job=q.persona();
        var sheet=s.character;
        var options=new ArrayList<>(List.of("聊聊","心愿","手记","研习"));
        boolean home=team.duty.atHome(s),stock=team.stocked(s);
        if(home)options.add("菜畦");
        else if(Bukkit.getPluginManager().isPluginEnabled("QidengCommons"))options.add("安家");
        if(stock)options.add("行囊");
        String recipe=stock?team.craft.suggest(s,home&&team.craft.table(s)):null;
        if(recipe!=null)options.add("制作");
        String product=recipe==null?null:Cookbook.cn(team.craft.catalog.get(recipe).product());
        var facts="同行"+q.days()+"天，"+(home?"在家园":"在外面")+"，"+s.task.mode.label+"。"
            +"共同经历"+s.notes.stamps(q)+"项，我收过"+s.notes.harvests()+"株庄稼。"
            +(stock?"我的行囊用了"+s.stock.bag.used()+"格，小麦"+s.stock.bag.count(Material.WHEAT)+"份。":"")
            +(product==null?"":"可一起核对"+product+"的配方。");
        var memory=connected()?Bridge.update(s,words):new Memory(s.interests,null,false);
        String identity=s.alias().isEmpty()?"":"，小名"+s.alias();
        String manner=s.lines.manner().isEmpty()?sheet.temper().style:s.lines.manner();
        var prompt=new Prompt(job.job,sheet.temper().title+"，"+manner+identity,team.models.story(s),
            sheet.wish(job),words,s.interests,facts,List.copyOf(options));
        String anecdote=memory.recall==null&&!memory.mentioned&&!words.matches(".*(心愿|梦想|你的愿望).*")
            ?team.models.anecdote(s,words):null;
        var fallback=anecdote==null?script(s,prompt,product,memory):new Result("聊聊",anecdote);
        long ticket=++s.exchange,revision=s.revision,stockVersion=stock?s.stock.rev:-1,opened=s.panels;
        var body=s.body;
        long deadline=System.nanoTime()+6_000_000_000L;
        s.nextQuestion=now+1550;
        Consumer<Result> finish=result->resume.accept(()->{
            if(s.exchange!=ticket||System.nanoTime()>=deadline||s.revision!=revision||s.body!=body
                    ||!close(team,s,gen)||s.panels!=opened||team.stocked(s)!=stock
                    ||stock&&s.stock.rev!=stockVersion)return;
            try{
                var plan=advise(result==null||!options.contains(result.subject)?fallback:result,recipe);
                if(letter!=null){
                    if(!letter.test(plan.line))return;
                    s.reminders.afterConversation(System.currentTimeMillis());
                }else{
                    if(!team.say(s,plan.line,"conversation",true))return;
                    team.note(s,CompanionBook.Mark.ANSWER);
                }
                if(!memory.next.equals(s.interests)){
                    team.book.interests(q.actor(),memory.next);
                    s.interests=memory.next;
                }
                s.advice=plan;
                if(panel)team.cards.show(s,"advice");
            }catch(Exception e){team.fault(s.owner,e);}
        });
        // Explicit preferences and authored wishes are facts. They never need a model to recall them.
        if(memory.recall==null&&!memory.mentioned&&!words.matches(".*(心愿|梦想|你的愿望).*")
                &&anecdote==null&&connected()&&Bridge.consider(prompt,finish))return true;
        Bukkit.getScheduler().runTask(team.plugin,()->finish.accept(null));
        return true;
    }
}
