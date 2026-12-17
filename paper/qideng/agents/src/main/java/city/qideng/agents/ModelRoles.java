package city.qideng.agents;

import java.io.IOException;
import java.nio.file.*;
import java.sql.SQLException;
import java.util.*;
import static city.qideng.agents.CharacterSheet.Temper;
import static city.qideng.agents.Partners.Seat;

/** Cosmetic identity is independent of the working role. A catalog entry is never an owner identity. */
final class ModelRoles {
    record Setting(String slot,String alias,CharacterSheet sheet,String voice,int look) {
        Setting {
            if(!slot.matches("base[0-5]|[0-9a-f]{64}")||look<0||look>=6||!alias.isEmpty()&&!PartnerPolicy.validName(alias))
                throw new IllegalArgumentException("bad costume setting");
        }
        Setting edit(String alias,CharacterSheet sheet,String voice){return new Setting(slot,alias,sheet,voice,look);}
        CompanionStyles.Style style(){return new CompanionStyles.Style(look,voice,slot.length()==64?slot:"");}
        Persona visual(){return Persona.values()[look];}
        String name(Seat s){return alias.isEmpty()?s.owner.getName()+"的伙伴":alias;}
    }
    private static final Temper[] MOOD={Temper.SUNNY,Temper.WITTY,Temper.KIND,Temper.CURIOUS,Temper.STEADY,Temper.BRIEF};
    private final Partners team;
    record Lines(String greeting,String manner) {
        static final Lines EMPTY=new Lines("","");
        Lines {
            if(!greeting.equals(CharacterSheet.clean(greeting,28))||!manner.equals(CharacterSheet.clean(manner,36)))
                throw new IllegalArgumentException("invalid companion lines");
        }
    }
    private record Sketch(int portrait,String first,String again,List<String> keywords,String answer) {}
    private final Map<String,Sketch> sketches=new HashMap<>();
    private final Map<String,Setting> curated=new HashMap<>(),travellers=new HashMap<>();
    ModelRoles(Partners team){
        this.team=team;
        try(var in=Objects.requireNonNull(team.plugin.getResource("traveller-roles.tsv"))){
            for(String row:new String(in.readAllBytes(),java.nio.charset.StandardCharsets.UTF_8).lines().toList()){
                String[] v=row.split("\t",-1);
                if(v.length!=7||!v[0].matches("[0-9a-f]{64}")||!PartnerPolicy.validName(v[1]))throw new IOException("traveller role");
                var role=new Setting(v[0],v[1],sheet(Temper.valueOf(v[2]),v[5],v[6]),v[3],Integer.parseInt(v[4]));
                if(!team.styles.matches(role.visual(),role.voice())||travellers.put(role.slot(),role)!=null)
                    throw new IOException("traveller voice "+role.alias());
            }
            if(travellers.size()!=23)throw new IOException("traveller collection");
        }catch(IOException ex){throw new java.io.UncheckedIOException(ex);}
        Path path=team.plugin.getDataFolder().toPath().resolve("model-roles.tsv");
        if(!Files.exists(path))return;
        try {
            if(!Files.isRegularFile(path,LinkOption.NOFOLLOW_LINKS)||Files.size(path)>32768)throw new IOException();
            var rows=Files.readAllLines(path);
            if(rows.size()>48)throw new IOException();
            for(String row:rows){
                var v=row.split("\t",-1);
                if((v.length!=7&&v.length!=12)||!v[0].matches("[0-9a-f]{64}")||!PartnerPolicy.validName(v[1])
                        ||v[5].isBlank()||v[6].isBlank())throw new IOException();
                var setting=new Setting(v[0],v[1],sheet(Temper.valueOf(v[2]),v[5],v[6]),v[3],Integer.parseInt(v[4]));
                if(v.length==12){
                    int portrait=Integer.parseInt(v[7]);
                    var words=List.of(v[10].split("\\|",-1));
                    if(portrait<0||portrait>7||words.size()>16||words.stream().anyMatch(w->w.length()<2||w.length()>18)
                            ||v[8].isBlank()||v[9].isBlank()||v[11].isBlank())throw new IOException();
                    sketches.put(v[0],new Sketch(portrait,Objects.requireNonNull(CharacterSheet.clean(v[8],28)),
                        Objects.requireNonNull(CharacterSheet.clean(v[9],28)),words,Objects.requireNonNull(CharacterSheet.clean(v[11],64))));
                }
                if(!team.styles.matches(setting.visual(),setting.voice())||curated.put(setting.slot(),setting)!=null)
                    throw new IOException();
            }
            team.plugin.getLogger().info("COMPANION modelProfiles="+curated.size());
        }catch(IOException|RuntimeException invalid){
            curated.clear();sketches.clear();
            team.plugin.getLogger().warning("Ignored invalid model-roles.tsv. Using standard costume profiles.");
        }
    }
    private static CharacterSheet sheet(Temper temper,String origin,String wish){
        return new CharacterSheet(temper,Objects.requireNonNull(CharacterSheet.clean(origin,56)),
            Objects.requireNonNull(CharacterSheet.clean(wish,28)));
    }
    private static Setting standard(int i){
        var job=Persona.values()[i];
        return new Setting("base"+i,job.name,sheet(MOOD[i],job.story,CharacterSheet.DEFAULT.wish(job)),job.voice,i);
    }
    private Setting preset(Seat s,String key){
        if(key.matches("base[0-5]"))return standard(key.charAt(4)-'0');
        var item=team.styles.remembered(s,key);
        if(item==null)return null;
        var itemRole=curated.getOrDefault(key,travellers.get(key));
        if(itemRole!=null&&(item.sex().equals("通用")||item.sex().equals(CompanionStyles.sex(itemRole.visual()))))
            return itemRole;
        int base=item.sex().equals("男")?5:0;
        var seed=standard(base);
        String name=PartnerPolicy.validName(item.title())?item.title():seed.alias();
        return new Setting(key,name,seed.sheet(),seed.voice(),base);
    }
    Setting read(Seat s,String key)throws SQLException{
        if(key.isEmpty())return null;
        Setting base=preset(s,key);
        if(base==null)return null;
        var found=team.book.edited(s.profile.actor(),base);
        return team.styles.matches(found.visual(),found.voice())?found:base;
    }
    private static String slot(Seat s){return s.link==null?"custom":s.link.slot();}
    int portrait(String digest){
        var x=sketches.get(digest);return x==null?-1:x.portrait;
    }
    int portrait(Seat s){
        var selected=team.styles.selected(s);
        return selected==null?-1:portrait(selected.digest());
    }
    private boolean authored(Setting set){
        var base=set==null?null:curated.get(set.slot());
        return base!=null&&base.sheet().origin().equals(set.sheet().origin());
    }
    private String named(Setting set,String line){
        var base=curated.get(set.slot());
        return line.replace(base.alias(),set.alias().isEmpty()?"你的同行搭档":set.alias());
    }
    String story(Setting set,Persona job){
        String story=set.sheet().story(job);
        return authored(set)?named(set,story):story;
    }
    String story(Seat s){
        return s.link==null?s.character.story(s.profile.persona()):story(s.link,s.profile.persona());
    }
    private Sketch speaker(Seat s){
        var base=curated.get(slot(s));
        return base!=null&&authored(s.link)&&base.sheet().temper()==s.character.temper()?sketches.get(slot(s)):null;
    }
    String greeting(Seat s,boolean familiar){
        if(!s.lines.greeting().isBlank())return s.lines.greeting();
        var x=speaker(s);
        return x!=null?named(s.link,familiar?x.again:x.first):s.character.greeting(s.profile.persona(),familiar);
    }
    String reply(Seat s,PartnerPolicy.Intent intent,String fallback){
        return switch(intent){
            case WORK->story(s);
            case HELLO,NONE->greeting(s,s.profile.days()>1||s.profile.care()>0);
            default->fallback;
        };
    }
    String anecdote(Seat s,String words){
        var x=speaker(s);
        if(x==null||words.length()>48)return null;
        var normalized=PartnerPolicy.normal(words);
        return x.keywords.stream().anyMatch(normalized::contains)?named(s.link,x.answer):null;
    }
    void lines(Seat s,Lines next)throws SQLException{
        team.book.lines(s.profile.actor(),slot(s),next);
        s.lines=next;s.advice=null;s.exchange++;s.revision++;
    }
    private void put(Seat s,Setting value)throws SQLException{
        s.lines=team.book.lines(s.profile.actor(),value.slot());
        s.link=value;
        s.character=value.sheet();s.style=value.style();
        s.sample=null;s.fitting=null;s.advice=null;s.exchange++;
    }
    void load(Seat s)throws SQLException{
        var actor=s.profile.actor();
        String active=team.book.link(actor);
        var linked=read(s,active);
        if(linked!=null){put(s,linked);return;}
        s.link=null;
        s.lines=team.book.lines(actor,slot(s));
        s.character=team.book.persona(actor);
        team.styles.loadBase(s);
        if(!active.isEmpty()){
            team.book.link(actor,"");
            s.owner.sendMessage("这套模型暂不在衣橱里，已恢复原设定。单独写给这套的人设仍保留。");
        }
    }
    void adopt(Seat s,String key)throws SQLException{
        if(key.isEmpty()&&s.link==null)return;
        if(key.length()==64&&team.styles.find(s,key)==null){
            s.owner.sendMessage("这套衣装还未加载。请等衣橱就绪后再试。");return;
        }
        var target=read(s,key);
        if(!key.isEmpty()&&target==null){s.owner.sendMessage("这套衣装已收起，请重新打开衣橱。");return;}
        if(target!=null&&!target.alias().isEmpty()&&team.conflict(s.owner,target.alias())){
            s.owner.sendMessage("这里有人也叫这个名字，离开同名居民几步再换吧。");return;
        }
        if(target!=null&&target.equals(s.link))return;
        team.book.link(s.profile.actor(),key);
        if(target!=null)put(s,target);
        else load(s);
        s.fitting=null;s.advice=null;s.exchange++;
        team.refit(s);
        s.owner.sendMessage((target==null?"已恢复原设定。":"已整套采用。")+s.name()+" · "+s.character.temper().title()
            +" · "+team.styles.get(s,s.style.voice()).title()+"。职业和行囊已保留。");
    }
    void edit(Seat s,Setting value)throws SQLException{
        if(s.link==null||!value.slot().equals(s.link.slot())||!team.styles.matches(value.visual(),value.voice()))
            throw new IllegalArgumentException("invalid model edit");
        team.book.edit(s.profile.actor(),value);
        put(s,value);
    }
    void character(Seat s,CharacterSheet next)throws SQLException{
        if(s.link!=null)edit(s,s.link.edit(s.link.alias(),next,s.link.voice()));
        else {team.book.persona(s.profile.actor(),next);s.character=next;}
    }
}
