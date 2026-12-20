package city.qideng.society;

import city.qideng.commons.Correspondents.CompanionMind;
import java.util.*;
import java.util.function.Consumer;
import org.bukkit.Bukkit;
import org.bukkit.plugin.ServicePriority;

/** Shared local model and vocabulary. The caller owns all per-companion state and delivery. */
final class Confidant implements CompanionMind {
    private final Society city;
    private Confidant(Society city){this.city=city;}
    static void start(Society city){
        Bukkit.getServicesManager().register(CompanionMind.class,new Confidant(city),city,ServicePriority.Normal);
    }
    private static final Set<String> ALLOWED=Set.of("聊聊","手记","菜畦","制作","行囊","研习","心愿","安家");
    @Override public Preferences preferences(String previous,String words){
        String normalized=Taste.update(previous,"","");
        if(!Brain.acceptable(words))return new Preferences(normalized,null,false);
        String known=Taste.requested(words,normalized);
        if(known!=null||words.matches(".*[？?].*"))return new Preferences(normalized,known,false);
        String add=Taste.stated(words,true),drop=Taste.stated(words,false);
        return new Preferences(Taste.update(normalized,add,drop),null,!add.isEmpty()||!drop.isEmpty());
    }
    @Override public boolean consider(Prompt x,Consumer<Answer> complete){
        if(!Bukkit.isPrimaryThread()||!city.isEnabled()||!ALLOWED.containsAll(x.suggestions())
                ||x.suggestions().size()>ALLOWED.size()||!Brain.acceptable(x.words())
                ||!Brain.acceptable(x.manner())||!Brain.acceptable(x.origin())||!Brain.acceptable(x.wish()))return false;
        var memory=Taste.update(x.interests(),"","");
        var data=Map.of("职业",x.job(),"性格",x.manner(),"来历",x.origin(),"心愿",x.wish(),
            "旅人主动告诉我的喜好",memory,"同行实况",x.situation(),"听到的话",x.words());
        return city.brain.personal(data,x.suggestions(),reply->complete.accept(
            reply==null?null:new Answer(reply.topic(),reply.line())));
    }
}
