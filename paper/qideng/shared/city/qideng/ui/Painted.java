package city.qideng.ui;

import io.papermc.paper.dialog.Dialog;
import io.papermc.paper.registry.data.dialog.ActionButton;
import io.papermc.paper.registry.data.dialog.action.DialogAction;
import io.papermc.paper.registry.data.dialog.DialogBase;
import io.papermc.paper.registry.data.dialog.body.DialogBody;
import io.papermc.paper.registry.data.dialog.type.DialogType;
import java.util.*;
import net.kyori.adventure.key.Key;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.ShadowColor;
import net.kyori.adventure.text.format.TextColor;
import org.bukkit.entity.Player;


/** A normal 26.3 Dialog. Only the frame, portraits and tabs use the opt-in bitmap font. */
public final class Painted {
    private Painted() {}
    public static final String LOADED="qideng:folio-loaded";
    private static final Key ART = Key.key("qideng:folio");
    public static final TextColor AMBER = TextColor.color(0xffd084), JADE = TextColor.color(0x9be4ca),
        CREAM = TextColor.color(0xfff0d8), MIST = TextColor.color(0xc3d9dc), DARK = TextColor.color(0x3d2717);
    public record Tab(int icon,String text,String tip,ClickEvent<?> click) {}

    private static Component art(int code) {
        return Component.text(Character.toString(code)).font(ART).shadowColor(ShadowColor.none());
    }
    private static Component space(int px) { return art(0xe200+306+px); }
    public static Component right(Component text) { return Component.empty().append(space(102)).append(text); }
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
    /** Empty keys leave the bottom two lines available above a native form or player list. */
    public static DialogBody panel(int portrait,List<Tab> keys,Component[] lines) {
        if(portrait<0 || portrait>=40 || lines.length!=18) throw new IllegalArgumentException();
        var background=art(0xe100).append(space(-1)).append(art(0xe101)).append(space(-291)).append(art(0xe120+portrait));
        if(keys.isEmpty()) lines[0]=background.append(space(197));
        else {
            // Bitmap ascent is fixed per icon in folio.py. A second-row glyph never belongs on line zero.
            if(keys.size()!=6) throw new IllegalArgumentException();
            for(int i=0;i<6;i++) {
                int icon=keys.get(i).icon();
                if(icon<0 || icon>8 || (i>=3)!=(icon>=3 && icon<=5)) throw new IllegalArgumentException("tab row");
            }
            lines[0]=background.append(tabs(keys.get(0),keys.get(1),keys.get(2),103));
            lines[1]=tabs(keys.get(3),keys.get(4),keys.get(5),0);
            lines[13]=labels(keys.get(0),keys.get(1),keys.get(2));
            lines[15]=labels(keys.get(3),keys.get(4),keys.get(5));
        }
        // Reserve the full extent, including the cursor's furthest point before it backtracks.
        lines[17]=space(306);
        var content=Component.join(net.kyori.adventure.text.JoinConfiguration.newlines(),lines);
        return DialogBody.plainMessage(content,320);
    }
    public static void show(Player p,String title,int portrait,List<Tab> keys,Component[] lines) {
        show(p,title,panel(portrait,keys,lines),keys,3);
    }
    /** A focusable alternative to inline bitmap hit targets. Both paths use identical one-shot callbacks. */
    public static void show(Player p,String title,DialogBody art,List<Tab> keys,int columns) {
        show(p,title,art,keys,columns,0);
    }
    public static void show(Player p,String title,DialogBody art,List<Tab> keys,int columns,int shortcuts) {
        var nativeKeys=keys.stream().map(t->ActionButton.create(Component.text(t.text(),CREAM),
            null,columns==2?139:96,DialogAction.staticAction(t.click()))).toList();
        var chooser=DialogBase.builder(Component.text(title,AMBER)).pause(false).canCloseWithEscape(true)
            .body(List.of(art)).build();
        var actions=Dialog.create(f->f.empty().base(chooser).type(DialogType.multiAction(nativeKeys,null,columns)));
        var key=ActionButton.create(Component.text("手柄  ·  按键选择",MIST),Component.text("打开可逐项聚焦的按钮",JADE),
            shortcuts>0?102:136,DialogAction.staticAction(ClickEvent.showDialog(actions)));
        var dock=new java.util.ArrayList<ActionButton>();
        dock.add(key);
        if(shortcuts>0) dock.addAll(nativeKeys.subList(keys.size()-shortcuts,keys.size()));
        var base=DialogBase.builder(Component.text(title,AMBER))
            .pause(false).canCloseWithEscape(true).body(List.of(art)).build();
        p.showDialog(Dialog.create(f->f.empty().base(base).type(DialogType.multiAction(dock,null,dock.size()))));
    }
}
