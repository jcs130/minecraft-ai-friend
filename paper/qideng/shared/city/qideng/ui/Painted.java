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
    /** Only the portrait and the copy live in the body. Each choice is a real widget once. */
    public static DialogBody panel(int portrait,Component[] lines) {
        if(portrait<0 || portrait>=40 || lines.length!=18) throw new IllegalArgumentException();
        lines[0]=art(0xe100).append(space(-1)).append(art(0xe101)).append(space(-291))
            .append(art(0xe120+portrait)).append(space(197));
        lines[17]=space(306);
        return DialogBody.plainMessage(Component.join(net.kyori.adventure.text.JoinConfiguration.newlines(),lines),320);
    }

    private static int emblem(Tab t) {
        return switch(t.text()) {
            case "任务指引","任务","委托" -> 10;
            case "好友簿","通信","名录" -> 7;
            case "悄悄说","聊天" -> 4;
            case "背包" -> 0;
            case "家园","城务","去哪里" -> 12;
            case "我的伙伴" -> 17;
            case "我的衣橱" -> 8;
            case "世界任务" -> 6;
            case "留影手账" -> 19;
            case "语音" -> 16;
            case "技能" -> 11;
            case "更多" -> 1;
            default -> 9;
        };
    }

    public static void show(Player p,String title,DialogBody art,List<Tab> keys,int columns,boolean parchment) {
        var buttons=new ArrayList<ActionButton>(keys.size());
        for(Tab t:keys) {
            int symbol=emblem(t);
            int theme=switch(symbol) {
                case 10,0,19 -> 2;
                case 4,6 -> 5;
                case 8,9,17 -> 3;
                case 1 -> 0;
                default -> 1;
            };
            var label=parchment?Desk.ticket(columns==3,t.text(),t.text().startsWith("◆")?Desk.RUST:Desk.INK)
                :Desk.compact(t.text(),theme,symbol);
            // Controller focus keeps a tooltip open over the row below. Keep the grid unobstructed.
            buttons.add(ActionButton.create(label,null,columns==3?101:148,DialogAction.staticAction(t.click())));
        }
        var base=DialogBase.builder(Component.text(title,AMBER))
            .pause(false).canCloseWithEscape(true).body(List.of(art)).build();
        p.showDialog(Dialog.create(f->f.empty().base(base).type(DialogType.multiAction(buttons,null,columns))));
    }
}
