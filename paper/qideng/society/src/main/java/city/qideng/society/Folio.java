package city.qideng.society;

import city.qideng.ui.Painted;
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
    static void show(Player p,Person x,boolean near,String where,List<Tab> keys,Lessons.Lesson lesson) {
        // Center every line in a 300 pixel canvas. All art fits the stock 320 px minimum GUI.
        int portrait=x.island()?34+ISLAND.indexOf(x.key()):x.index();
        Component[] lines=new Component[18];
        Arrays.fill(lines,Component.empty());
        if(lesson==null) biography(lines,x,near,where);
        else {
            lines[2]=right(Component.text(lesson.title(),AMBER).decorate(TextDecoration.BOLD));
            lines[4]=right(Component.text(lesson.subtitle(),JADE));
            for(int i=0;i<4;i++) lines[i+6]=right(Component.text(lesson.lines().get(i),CREAM));
            lines[11]=right(Component.text(lesson.guidance(),AMBER));
        }
        Painted.show(p,"灯河百相  ·  "+(lesson==null?"居民簿":x.name()),portrait,keys,lines);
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
