package city.qideng.society;

import city.qideng.commons.Correspondents;
import java.util.*;
import java.util.regex.Pattern;
import org.bukkit.Bukkit;
import org.bukkit.entity.Player;

/** One exact public character name or an unambiguous profession. Never interprets free text as a command. */
final class AskDirections {
    private static final Pattern ASK=Pattern.compile("^(?:请问|麻烦问一下|请|我想知道)?(?:一下)?([\\p{IsHan}]{2,10}?)(?:现在)?(?:在哪儿|在哪里|在哪|在什么地方|怎么找|去哪找|去哪了|在哪边|在哪个位置)(?:啊|呢|呀|吗)?$");
    private static final Pattern GO=Pattern.compile("^(?:请|麻烦)?(?:带我去找|带我找|我想找|我去找|怎么找到|怎么去找|去哪找|帮我找|找一下|找)([\\p{IsHan}]{2,10}?)(?:吧|啊|呀)?$");
    static String requested(String line){
        if(line==null||line.length()>38)return null;
        var text=line.strip().replaceAll("[ ，,　]","").replaceFirst("[?？。！!]+$","");
        for(Pattern form:List.of(ASK,GO)){
            var m=form.matcher(text);
            if(m.matches())return m.group(1);
        }
        return null;
    }
    static boolean request(Society city,Player player,String line){
        return ask(city,player,requested(line));
    }
    static boolean spoken(Society city,Player player,String line){
        String name=requested(line);
        if(name==null)return false;
        // Confusions measured with the local ASR. Only the name inside a direction request is resolved.
        // An exact, registered name always wins. Captions and player messages are never rewritten.
        for(var x:city.cast.directory.values())if(x.name().equals(name)||x.job().equals(name))return ask(city,player,name);
        return ask(city,player,switch(name){
            case "工会文书" -> "公会文书";
            case "码头钥师" -> "码头药师";
            case "灵夕" -> "林汐";
            default -> name;
        });
    }
    private static boolean ask(Society city,Player player,String name){
        if(name==null || !city.ready(player) || !player.hasPermission("qideng.travel")
            || !player.hasPermission("qideng.chat.local") || !Bukkit.getPluginManager().isPluginEnabled("QidengCommons"))return false;
        return forward(city,player,name);
    }
    private static boolean forward(Society city,Player player,String name){
        String id=null;
        var jobs=new ArrayList<Cast.Person>();
        for(var x:city.cast.directory.values()){
            if(x.distant()||x.companion())continue;
            if(name.equals(x.name())){
                if(id!=null)return false;
                id=x.id();
            }else if(name.equals(x.job()) || name.length()>=2&&x.job().endsWith(name))jobs.add(x);
        }
        if(id==null && jobs.size()==1)id=jobs.getFirst().id();
        if(id==null){
            if(jobs.size()<2)return false;
            String names=String.join("、",jobs.stream().map(Cast.Person::name).limit(6).toList());
            player.sendMessage("有几位"+name+"。"+names+"，你想找谁？说「带我找"+jobs.getFirst().name()+"」就行。");
            return true;
        }
        for(var entry:Bukkit.getServicesManager().getRegistrations(Correspondents.Guidance.class)){
            if(entry.getPlugin().isEnabled() && entry.getPlugin().getName().equals("QidengCommons"))
                return entry.getProvider().seek(player,id);
        }
        return false;
    }
}