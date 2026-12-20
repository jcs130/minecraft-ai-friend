package city.qideng.agents;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.sql.SQLException;
import java.util.*;
import static city.qideng.agents.Partners.Seat;

/** Immutable voice and outfit keys. No URLs, filesystem paths, player profiles or model uploads. */
final class CompanionStyles {
    record Style(int outfit,String voice,String model) {}
    record Fitting(String digest,long generation,long expires) {}
    record Choice(String digest,String key,String title,String sex,String credit) {}
    private static final class Wardrobe {
        static city.qideng.commons.Correspondents.PersonalWardrobe catalog(){
            var provider=org.bukkit.Bukkit.getServicesManager().getRegistration(
                    city.qideng.commons.Correspondents.PersonalWardrobe.class);
            return provider!=null&&provider.getPlugin().isEnabled()&&
                provider.getPlugin()==org.bukkit.Bukkit.getPluginManager().getPlugin("QidengWardrobe")
                ?provider.getProvider():null;
        }
        static boolean active(Seat s){
            var c=catalog();return c!=null&&c.active(s.owner);
        }
        static boolean tryOn(Seat s,long generation,String digest){
            var c=catalog();
            return c!=null&&c.preview(s.owner,s.body,generation,digest);
        }
        static Choice remembered(Seat s,String digest){
            var c=catalog();if(c==null)return null;
            var item=c.remembered(s.owner,digest);
            return item==null?null:new Choice(item.digest(),item.key(),item.title(),item.sex(),item.credit());
        }
        static List<Choice> list(Seat s){
            var c=catalog();if(c==null)return List.of();
            return c.collection(s.owner).stream().map(item->new Choice(item.digest(),item.key(),
                item.title(),item.sex(),item.credit())).toList();
        }
    }
    private boolean available(){
        var pm=org.bukkit.Bukkit.getPluginManager();
        return pm.isPluginEnabled("QidengCommons")&&pm.isPluginEnabled("QidengWardrobe");
    }
    List<Choice> choices(Seat s){return available()?Wardrobe.list(s):List.of();}
    boolean active(Seat s){return available()&&Wardrobe.active(s);}
    Choice remembered(Seat s,String digest){return available()?Wardrobe.remembered(s,digest):null;}
    Choice find(Seat s,String digest){
        for(var choice:choices(s))if(choice.digest.equals(digest))return choice;
        return null;
    }
    void tryOn(Seat s,String digest){
        long gen=team.generation(s.owner,s.body);
        if(gen<1||find(s,digest)==null||!active(s)||!Scene.visible(s.owner,s.body,6)||!Wardrobe.tryOn(s,gen,digest)){
            s.owner.sendMessage("请在衣橱开启居民显示，走到离伙伴六格以内再试。");
            return;
        }
        s.fitting=new Fitting(digest,gen,System.nanoTime()+12_000_000_000L);
        s.owner.sendActionBar(net.kyori.adventure.text.Component.text("试穿 12 秒  ·  右键伙伴确认穿戴  ·  到时自动还原"));
    }
    String fitting(Seat s){
        var fit=s.fitting;s.fitting=null;
        if(fit==null||System.nanoTime()>=fit.expires||team.generation(s.owner,s.body)!=fit.generation
                ||!active(s)||find(s,fit.digest)==null)return null;
        return "model-"+fit.digest;
    }
    boolean fits(Seat s,Choice choice){
        return choice!=null&&(choice.sex.equals("通用")||choice.sex.equals(sex(s.visual())));
    }
    Choice selected(Seat s){
        if(s.style.model.isEmpty())return null;
        for(var g:choices(s))if(g.digest.equals(s.style.model)&&fits(s,g))return g;
        return null;
    }
    String model(Seat s){
        var g=selected(s);
        return g!=null?g.key:"";
    }
    String title(Seat s){
        var g=selected(s);
        return g!=null&&active(s)?g.title:LOOKS[s.style.outfit];
    }
    record Timbre(String key,String sex,String age,String trade) {
        String title(){return sex+" · "+age+" · "+trade;}
        String label(Persona role){return sex+" · "+age+" · "+(role.voice.equals(key)?"本职声线":trade+"音色");}
    }
    private final Map<String,Timbre> voices=new LinkedHashMap<>();
    static final String[] LOOKS={"金灯斗篷","麦穗围裙","青枝药囊","紫藤书衣","铜扣工装","松风行装"};
    private final Partners team;
    CompanionStyles(Partners team){
        this.team=team;
        try(var in=new BufferedReader(new InputStreamReader(Objects.requireNonNull(
                team.plugin.getResource("companions.voices")),StandardCharsets.UTF_8))){
            for(String row;(row=in.readLine())!=null;){
                var a=row.split("\t");
                if(a.length!=4||!a[0].matches("[a-z][a-z0-9_]{1,15}")||!a[1].matches("男|女")||a[3].isBlank()
                        ||voices.put(a[0],new Timbre(a[0],a[1],a[2],a[3]))!=null)throw new IOException("invalid cast");
            }
            if(voices.size()!=111)throw new IOException("incomplete companion cast");
            for(Persona p:Persona.values())if(!fits(p,voices.get(p.voice)))throw new IOException("unexpected voice");
        }catch(IOException e){throw new UncheckedIOException(e);}
    }
    static String sex(Persona role){
        return switch(role){case SMITH,SCOUT->"男";default->"女";};
    }
    boolean fits(Persona p,Timbre t){return t!=null&&t.sex.equals(sex(p));}
    private static boolean fits(Persona p,int look){
        return look>=0&&look<LOOKS.length&&sex(p).equals(sex(Persona.values()[look]));
    }
    private static int score(Persona p,Timbre t){
        if(t.key.equals(p.voice))return 0;
        String match=switch(p){
            case BAKER->"烘|麦|厨|面包|糕|果|梨|茶|餐";
            case HERBALIST->"药|牧师|花|医|草";
            case TRAIL->"灯|图|导|渡|船|旅|向";
            case CLERK->"书|典|驿|文|墨|抄";
            case SMITH->"铁|修|石|建|造|匠|工坊|锻";
            case SCOUT->"猎|山|旅|林|驿|野|向导|绘图";
        };
        int score=t.trade.matches(".*("+match+").*")?1:5;
        boolean age=switch(p){case SMITH->t.age.equals("中年");case SCOUT,CLERK->t.age.equals("成年");default->t.age.equals("青年");};
        return score+(age?0:t.age.equals("年长")?3:1);
    }
    List<Timbre> list(Persona role){
        return voices.values().stream().filter(t->fits(role,t)).sorted(Comparator.comparingInt(t->score(role,t))).toList();
    }
    Timbre get(Seat s,String key){
        var t=voices.get(key);
        return fits(s.visual(),t)?t:null;
    }
    boolean matches(Persona p,String key){return fits(p,voices.get(key));}
    String describe(ModelRoles.Setting set){return voices.get(set.voice()).title();}
    void loadBase(Seat s) throws SQLException {
        var p=s.profile.persona();
        var saved=team.book.appearance(s.profile);
        s.style=saved!=null&&saved.outfit>=0&&saved.outfit<LOOKS.length&&matches(Persona.values()[saved.outfit],saved.voice)
            ?saved:new Style(p.ordinal(),p.voice,"");
        s.sample=null;
    }
    void changeBase(Seat s,boolean male)throws SQLException{
        if(s.link!=null||sex(s.visual()).equals(male?"男":"女"))return;
        Persona p=male?Persona.SCOUT:Persona.TRAIL;
        var target=new Style(p.ordinal(),p.voice,"");
        team.book.appearance(s.profile,target);
        s.style=target;s.sample=null;s.fitting=null;s.advice=null;s.exchange++;
        team.refit(s);
        s.owner.sendMessage("已配好"+sex(p)+"声和普通行装。人设、职业和独立行囊保留。");
    }
    void change(Seat s,int look,String voice,String model) throws SQLException {
        if(s.link!=null){
            if(s.style.outfit()!=look||!s.style.model().equals(model)||get(s,voice)==null)return;
            if(!s.style.voice().equals(voice)){
                team.models.edit(s,s.link.edit(s.alias(),s.character,voice));
                team.refit(s);
                s.owner.sendMessage("已记住这套行装和音色。只改了当前这套。");
            }
            return;
        }
        if(!model.isEmpty()&&!model.equals(s.style.model)
                &&(!active(s)||!fits(s,find(s,model)))){
            s.owner.sendMessage("先在行装面板开启立体衣装和居民显示。");return;
        }
        if(!fits(s.visual(),look)||get(s,voice)==null)return;
        var style=new Style(look,voice,model);
        if(!style.equals(s.style)){
            team.book.appearance(s.profile,style);
            s.style=style;
            s.sample=null;
            team.refit(s);
        }
        s.owner.sendMessage("已记住这套行装和音色。"+title(s)+" · "+get(s,voice).label(s.profile.persona()));
    }
    boolean accepts(Seat s,String role){
        return s.style!=null&&get(s,role)!=null&&(s.style.voice.equals(role)
            ||role.equals(s.sample)&&System.nanoTime()-s.sampleTime<25_000_000_000L);
    }
    void preview(Seat s,String key){
        long gen=team.generation(s.owner,s.body);
        if(gen<1||!Scene.visible(s.owner,s.body,6)||get(s,key)==null){s.owner.sendMessage("走到我身边再试听吧。");return;}
        long now=System.nanoTime();
        if(s.sampleTime!=0&&now-s.sampleTime<3_500_000_000L){s.owner.sendMessage("稍等一下再试听吧。");return;}
        s.sample=key;s.sampleTime=now;
        if(!team.voice.offer(s.owner,s.body,gen,key,team.models.greeting(s,false))){
            s.sample=null;
            s.owner.sendMessage("暂时不能试听。先连上语音，结束私聊，开启仅收听并等上一句播完。");
        }else s.owner.sendMessage("正在试听 "+get(s,key).label(s.profile.persona())+"。只给你听，还没有换声。");
    }
}
