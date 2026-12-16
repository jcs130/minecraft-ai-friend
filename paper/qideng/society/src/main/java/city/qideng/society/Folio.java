package city.qideng.society;

import city.qideng.ui.Painted;
import city.qideng.ui.Desk;
import java.util.*;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.entity.Player;
import static city.qideng.society.Cast.Person;
import static city.qideng.ui.Painted.*;

final class Folio {
    private static final List<String> TOWNS=List.of("云津里","杉岚宿","白石镇","百工渡","浮空岛");
    private static final List<String> ISLAND=List.of("linxi","suli","vera","mia","barton","allen");
    static boolean supported(Person x) {
        return !x.distant() && TOWNS.contains(x.district()) && (!x.island() || ISLAND.contains(x.key()));
    }
    static io.papermc.paper.registry.data.dialog.body.DialogBody chat(Person x,String words) {
        int portrait=x.island()?34+ISLAND.indexOf(x.key()):x.index();
        Component[] lines=new Component[18];
        Arrays.fill(lines,Component.empty());
        lines[2]=right(Component.text(x.name(),AMBER).decorate(TextDecoration.BOLD));
        lines[4]=right(Component.text(x.district()+"   ·   "+x.job(),JADE));
        for(int i=0;i<4 && !words.isEmpty();i++) {
            int n=Math.min(17,words.length());
            if(n<words.length()) for(int k=n;k>=8;k--) {
                if("，。？！、".indexOf(words.charAt(k-1))>=0) { n=k; break; }
            }
            lines[7+2*i]=right(Component.text(words.substring(0,n),CREAM));
            words=words.substring(n);
        }
        lines[15]=right(Component.text("写给"+x.name()+"   ·   仅彼此可见",MIST));
        return panel(portrait,List.of(),lines);
    }
    static void show(Player p,Person x,boolean near,String where,List<Tab> keys,Lessons.Lesson lesson,boolean skill) {
        // Center every line in a 300 pixel canvas. All art fits the stock 320 px minimum GUI.
        int portrait=x.island()?34+ISLAND.indexOf(x.key()):x.index();
        Component[] lines=new Component[18];
        Arrays.fill(lines,Component.empty());
        if(lesson==null) {
            biography(lines,x,near,where);
            Painted.show(p,"灯河百相  ·  居民簿",portrait,keys,lines);
            return;
        }
        Desk d=new Desk(skill?5:x.island()?3:2);
        if(skill) {
            d.center(1,156,lesson.title(),AMBER).center(3,156,lesson.subtitle(),JADE);
            for(int i=0;i<4;i++) d.text(6+2*i,43,lesson.lines().get(i),CREAM);
            d.center(14,156,lesson.guidance(),AMBER);
        } else {
            d.map(x.island(),lesson.title()+"   ·   "+lesson.subtitle());
            for(int i=0;i<4;i++) d.text(10+i,36,lesson.lines().get(i),Desk.INK);
            d.center(14,156,lesson.guidance(),Desk.SEA);
        }
        for(int i=0;i<keys.size();i++) {
            var t=keys.get(i);
            d.chip(16+i/3*2,12+98*(i%3),true,t.text(),Desk.INK,t.click(),t.tip());
        }
        Painted.show(p,"灯河百相  ·  "+x.name(),d.body(),keys,3);
    }

    private static void biography(Component[] lines,Person x,boolean near,String where) {
        lines[2]=right(Component.text(x.name(),AMBER).decorate(TextDecoration.BOLD)
            .append(Component.text("  ·  "+x.job(),CREAM).decoration(TextDecoration.BOLD,false)));
        lines[4]=right(Component.text(x.district()+"   ·   "+(near?"在你身边":"人物小传"),JADE));
        String story=x.story();
        var parts=new ArrayList<String>();
        for(int i=0;i<4 && !story.isEmpty();i++) {
            int cut=Math.min(18,story.length());
            if(cut<story.length() && "，。、！；？”".indexOf(story.charAt(cut))>=0) cut--;
            if(story.length()>18 && i<3) {
                for(int n=cut-1;n>=9 && story.length()-n-1<=(3-i)*18;n--) {
                    if("。！？，".indexOf(story.charAt(n))>=0) { cut=n+1; break; }
                }
            }
            String part=i==3 && story.length()>cut?story.substring(0,cut-1)+"…":story.substring(0,cut);
            parts.add(part);
            story=story.substring(cut);
        }
        for(int n=0;n<parts.size();n++) lines[6+(4-parts.size())/2+n]=right(Component.text(parts.get(n),CREAM));
        String caption=near?x.wish():where;
        if(caption.length()>16) caption=caption.substring(0,15)+"…";
        lines[11]=right(Component.text(near?"心愿  ":"寻访  ",AMBER).append(Component.text(caption,MIST)));
    }
}
