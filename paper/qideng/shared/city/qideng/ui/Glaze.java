package city.qideng.ui;

import java.util.*;
import net.kyori.adventure.key.Key;
import net.kyori.adventure.text.*;
import net.kyori.adventure.text.format.*;

/** One focusable, resizable dialog body. All copy stays in the regular font. */
public final class Glaze {
    private static final Key FACE=Key.key("qideng:lacquer");
    private static final TextColor HEADER=TextColor.color(0xffeed2);
    private static final ShadowColor SHADOW=ShadowColor.shadowColor(0xff070c17);
    private Glaze() {}
    private static Component mark(int code) {
        return Component.text(Character.toString(code)).font(FACE).shadowColor(ShadowColor.none());
    }
    private static Component space(int n) {
        if(Math.abs(n)>320) throw new IllegalArgumentException("paper width");
        return mark(0xee00+320+n);
    }
    private static Component ink(int theme,int slice) {
        int code=0xf100+48*theme+2*(slice-1);
        return Component.empty().append(mark(code)).append(space(-1)).append(mark(code+1));
    }
    private record Fragment(int start,int end,Style style) {}
    private static boolean flatten(Component item,StringBuilder text,List<Fragment> runs,Style base) {
        if(!(item instanceof TextComponent simple) || item.font()!=null ||
            item.clickEvent()!=null || item.hoverEvent()!=null || item.insertion()!=null) return false;
        var style=item.style().merge(base,Style.Merge.Strategy.IF_ABSENT_ON_TARGET);
        if(style.hasDecoration(TextDecoration.BOLD) || style.hasDecoration(TextDecoration.OBFUSCATED)) return false;
        int start=text.length();
        text.append(simple.content());
        if(text.length()>2048) return false;
        if(text.length()>start) runs.add(new Fragment(start,text.length(),style));
        for(Component child:item.children()) if(!flatten(child,text,runs,style)) return false;
        return true;
    }
    private static int advance(String line) {
        return line.codePoints().map(c->switch(c) {
            case '·' -> 2;
            case '−','×','◇','◆' -> 6;
            case '…','∞' -> 8;
            case 'Ⅰ','Ⅱ','Ⅲ' -> 4;
            default -> Desk.width(c);
        }).sum();
    }
    private static void emit(List<Component> rows,Component contents,int length) {
        rows.add(Component.empty().append(space(15)).append(contents).append(space(289-length)));
    }
    private static boolean paragraph(List<Component> rows,Component entry) {
        var text=new StringBuilder();
        var runs=new ArrayList<Fragment>();
        if(!flatten(entry,text,runs,Style.empty())) return false;
        String raw=text.toString();
        if(raw.codePoints().anyMatch(c->c>=0xe000 && c<=0xf8ff || c>0xffff)) return false;
        int pos=0;
        for(String line:Desk.split(raw,265)) {
            int end=pos+line.length();
            if(!raw.startsWith(line,pos)) return false;
            var word=Component.text();
            for(var part:runs) {
                int i=Math.max(pos,part.start),j=Math.min(end,part.end);
                if(j>i) word.append(Component.text(raw.substring(i,j)).style(part.style).shadowColor(SHADOW));
            }
            emit(rows,word.build(),advance(line));
            pos=end;
            if(pos<raw.length() && raw.charAt(pos)=='\n') pos++;
            if(rows.size()>27) return false;
        }
        return pos==raw.length();
    }
    public static int theme(String title) {
        if(title.matches(".*(雨夜|照|影|相册|相机|底片|长廊|展位|留念|画廊|旧物|樱花|馆藏).*")) return 0;
        if(title.matches(".*(共建|首领|首战|讨伐|远征|战报|试炼|世界|营地|哨|岗|齐心).*")) return 3;
        if(title.matches(".*(买|卖|市|交易|补货|订单|商|出价|交货|物资|库|收购|店|箱|柜|铺).*")) return 4;
        if(title.matches(".*(信|简|手记|日记|故事|书|笔记|私聊|写|聊天|消息|手艺|见闻|晨报).*")) return 1;
        return 2;
    }
    /** Return null for localised item names, interactive paragraphs and excess content.
     * The caller then uses the complete native layout, never a shortened transcript. */
    public static Component body(int theme,String heading,List<Component> paragraphs) {
        if(theme<0 || theme>4 || heading.isBlank() || heading.contains("\n") || Desk.width(heading)>201
            || heading.codePoints().anyMatch(c->c>=0xe000 && c<=0xf8ff || c>0xffff)) return null;
        var rows=new ArrayList<Component>();
        rows.add(Component.empty());
        int size=advance(heading);
        rows.add(Component.empty().append(space(23)).append(Component.text(heading,HEADER).shadowColor(SHADOW)).append(space(281-size)));
        rows.add(space(304));
        for(var p:paragraphs) {
            if(rows.size()>3) rows.add(space(304));
            if(!paragraph(rows,p)) return null;
        }
        if(rows.size()==3) rows.add(space(304));
        if(rows.size()>27) return null;
        rows.set(0,ink(theme,rows.size()-3));
        rows.add(space(304));
        return Component.join(JoinConfiguration.newlines(),rows);
    }
}
