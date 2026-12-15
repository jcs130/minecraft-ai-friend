package city.qideng.society;

import io.papermc.paper.dialog.Dialog;
import io.papermc.paper.registry.RegistryKey;
import io.papermc.paper.registry.data.dialog.DialogBase;
import io.papermc.paper.registry.data.dialog.body.DialogBody;
import io.papermc.paper.registry.data.dialog.type.DialogType;
import io.papermc.paper.registry.set.RegistrySet;
import java.util.*;
import net.kyori.adventure.key.Key;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.ShadowColor;
import net.kyori.adventure.text.format.TextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.entity.Player;
import static city.qideng.society.Cast.Person;

/** A normal 26.3 Dialog. Only the frame, portraits and tabs use the opt-in bitmap font. */
final class Folio {
    private static final Key ART = Key.key("qideng:folio");
    private static final TextColor AMBER = TextColor.color(0xffd084), JADE = TextColor.color(0x9be4ca),
        CREAM = TextColor.color(0xfff0d8), MIST = TextColor.color(0xc3d9dc), DARK = TextColor.color(0x3d2717);
    private static final List<String> TOWNS=List.of("云津里","杉岚宿","白石镇","百工渡","浮空岛");
    private static final List<String> ISLAND=List.of("linxi","suli","vera","mia","barton","allen");
    record Tab(int icon,String text,String tip,ClickEvent<?> click) {}

    private static Component art(int code) {
        return Component.text(Character.toString(code)).font(ART).shadowColor(ShadowColor.none());
    }
    private static Component space(int px) { return art(0xe200+306+px); }
    private static Component right(Component text) { return Component.empty().append(space(102)).append(text); }
    private static Component tab(Tab t) {
        return art(0xe150+t.icon()).clickEvent(t.click()).hoverEvent(HoverEvent.showText(Component.text(t.tip(),CREAM)));
    }
    private static Component tabs(Tab a,Tab b,Tab c,int back) {
        return space(115-back).append(tab(a)).append(space(3)).append(tab(b)).append(space(3))
            .append(tab(c)).append(space(11));
    }
    private static Component labels(Tab... row) {
        Component line=Component.empty().append(space(115));
        for(Tab t:row) {
            int w=t.text().length()*9, offset=(68-w)/2;
            line=line.append(space(offset)).append(Component.text(t.text(),t.icon()==0 || t.icon()==6?DARK:CREAM)
                .shadowColor(ShadowColor.none()).clickEvent(t.click()).hoverEvent(HoverEvent.showText(Component.text(t.tip(),CREAM))))
                .append(space(59-w-offset));
        }
        return line.append(space(12));
    }
    static boolean supported(Person x) {
        return !x.distant() && TOWNS.contains(x.district()) && (!x.island() || ISLAND.contains(x.key()));
    }
    static void show(Player p,Person x,boolean near,String where,List<Tab> keys,Lessons.Lesson lesson) {
        // Center every line in a 300 pixel canvas. All art fits the stock 320 px minimum GUI.
        int portrait=x.island()?34+ISLAND.indexOf(x.key()):x.index();
        Component[] lines=new Component[18];
        Arrays.fill(lines,Component.empty());
        lines[0]=art(0xe100).append(space(-1)).append(art(0xe101)).append(space(-291))
            .append(art(0xe120+portrait)).append(tabs(keys.get(0),keys.get(1),keys.get(2),103));
        lines[1]=tabs(keys.get(3),keys.get(4),keys.get(5),0);
        if(lesson==null) biography(lines,x,near,where);
        else {
            lines[2]=right(Component.text(lesson.title(),AMBER).decorate(TextDecoration.BOLD));
            lines[4]=right(Component.text(lesson.subtitle(),JADE));
            for(int i=0;i<4;i++) lines[i+6]=right(Component.text(lesson.lines().get(i),CREAM));
            lines[11]=right(Component.text(lesson.guidance(),AMBER));
        }
        lines[13]=labels(keys.get(0),keys.get(1),keys.get(2));
        lines[15]=labels(keys.get(3),keys.get(4),keys.get(5));
        // Reserve the full extent, including the cursor's furthest point before it backtracks.
        lines[17]=space(306);
        var content=Component.join(net.kyori.adventure.text.JoinConfiguration.newlines(),lines);
        var base=DialogBase.builder(Component.text("灯河百相  ·  "+(lesson==null?"居民簿":x.name()),AMBER))
            .pause(false).canCloseWithEscape(true).body(List.of(DialogBody.plainMessage(content,320))).build();
        p.showDialog(Dialog.create(factory->factory.empty().base(base).type(DialogType.dialogList(
            RegistrySet.valueSet(RegistryKey.DIALOG,List.of()),null,1,100))));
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
