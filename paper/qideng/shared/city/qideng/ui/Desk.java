package city.qideng.ui;

import io.papermc.paper.registry.data.dialog.body.DialogBody;
import java.util.*;
import net.kyori.adventure.key.Key;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.ShadowColor;
import net.kyori.adventure.text.format.TextColor;
import static city.qideng.ui.Painted.*;

/** Fixed-size canvases for the non-portrait pages. Chat and controls are real text.
 * Draw hit strips before text: vanilla resolves mouse styles in logical glyph order. */
public final class Desk {
    public static final TextColor DIM=TextColor.color(0x94b0be), INK=TextColor.color(0x493022),
        RUST=TextColor.color(0x89381f), SEA=TextColor.color(0x19534c);
    private static final Key FACE=Key.key("qideng:desk");
    private final Component[] rows;
    private final int[] x=new int[20];
    private final boolean paper;
    public static Component scene(int code) {
        return Component.text(Character.toString(code)).font(Key.key("qideng:story")).shadowColor(ShadowColor.none());
    }
    public Desk(int panel) { this(panel,panel==0?8:20); }
    public Desk(int panel,int lines) {
        if(!(lines==20 && panel!=0 || panel==0 && lines==8 || (panel==2 || panel==3) && (lines==11 || lines==17)))
            throw new IllegalArgumentException("panel height");
        rows=new Component[lines];
        if(panel<0 || panel>5) throw new IllegalArgumentException("panel");
        // 320 - 2*4 padding = 312. A 312 bitmap has a 313 advance. Centre the ink,
        // leaving enough horizontal slack for variable-width punctuation before the newline.
        Arrays.fill(rows,Component.empty().append(space(-6)));
        paper=panel>=2;
        int start=(panel==2 || panel==3) && lines!=20?0xe460+2*(panel-2)+(lines==17?4:0):0xe400+panel*2;
        rows[0]=panel<4?rows[0].append(art(start)).append(space(-1)).append(art(start+1)):
            rows[0].append(scene(0xe500+(panel-4)*2)).append(space(-1)).append(scene(0xe501+(panel-4)*2));
        x[0]=313;
    }
    public static Component art(int code) {
        return Component.text(Character.toString(code)).font(FACE).shadowColor(ShadowColor.none());
    }
    private static Component space(int px) {
        if(px< -320 || px>320) throw new IllegalArgumentException("desk spacing");
        return art(0xe800+320+px);
    }
    public static int width(int c) {
        return switch(c) {
            case '!',',','.',':',';','i','|',0x2019 -> 2;
            case 'l',39,96 -> 3;
            case ' ','I','[',']','t','"' -> 4;
            case '(',')','<','>','f','k','{','}' -> 5;
            case '@','~' -> 7;
            default -> c<127?6:9;
        };
    }
    public static int width(String text) { return text.codePoints().map(Desk::width).sum(); }
    public static String clip(String text,int max) {
        if(width(text)<=max) return text;
        var b=new StringBuilder();
        for(int c:text.codePoints().toArray()) {
            if((max-=width(c))<9) break;
            b.appendCodePoint(c);
        }
        return b+"…";
    }
    public static List<String> split(String text,int max) {
        var out=new ArrayList<String>();
        if(max<9) throw new IllegalArgumentException("narrow line");
        int start=0;
        while(start<text.length()) {
            int end=text.indexOf('\n',start);
            if(end<0) end=text.length();
            if(start==end) out.add("");
            else paragraph(out,text.substring(start,end),max);
            start=end+1;
        }
        return out;
    }
    // Keep Chinese pauses, closing quotes and short answers together, even in narrow chat bubbles.
    // Minimise line count first. Never discard text, split a code point or exceed the canvas.
    private static void paragraph(List<String> out,String text,int max) {
        int[] cp=text.codePoints().toArray();
        int n=cp.length;
        int[] next=new int[n], count=new int[n+1], cost=new int[n+1];
        for(int i=n-1;i>=0;i--) {
            count[i]=Integer.MAX_VALUE;
            for(int j=i,w=0;j<n && (w+=width(cp[j]))<=max;j++) {
                int lines=count[j+1]+1;
                if(lines>count[i]) continue;
                int penalty=cost[j+1];
                if(j+1<n) {
                    boolean pause="。！？…，、；：,.!? ".indexOf(cp[j])>=0;
                    penalty+=(pause?0:60)+(max-w)/2;
                    if("。！？，、；：）》」』】”’.,!?) ".indexOf(cp[j+1])>=0 || "（《「『【“‘(".indexOf(cp[j])>=0) penalty+=300;
                } else if(w<max/4) penalty+=90;
                if(lines<count[i] || penalty<=cost[i]) {
                    count[i]=lines; cost[i]=penalty; next[i]=j+1;
                }
            }
        }
        for(int i=0;i<n;i=next[i]) out.add(new String(cp,i,next[i]-i));
    }
    public Desk put(int row,int left,int size,Component item) {
        rows[row]=rows[row].append(space(left-x[row])).append(item);
        x[row]=left+size;
        return this;
    }
    public Desk text(int row,int left,String value,TextColor color) {
        return put(row,left,width(value),Component.text(value,color).shadowColor(ShadowColor.none()));
    }
    public Desk center(int row,int middle,String value,TextColor color) {
        return text(row,middle-width(value)/2,value,color);
    }
    public static Component link(Component c,ClickEvent<?> action,String hint) {
        return action==null?c:c.clickEvent(action).hoverEvent(HoverEvent.showText(Component.text(hint,CREAM)));
    }
    public Desk hit(int row,int left,int w,ClickEvent<?> action,String hint) {
        if(action!=null) {
            int code=switch(w) { case 31 -> 0xe409; case 96 -> 0xe40a; case 98 -> 0xe40b; default -> throw new IllegalArgumentException(); };
            put(row,left,w,w==96?art(code).clickEvent(action):link(art(code),action,hint));
        }
        return this;
    }
    public Desk link(int row,int left,String label,TextColor color,ClickEvent<?> click,String hint) {
        return put(row,left,width(label),link(Component.text(label,color).shadowColor(ShadowColor.none()),click,hint));
    }
    public Desk map(boolean sky,String title) {
        if(!paper) throw new IllegalStateException("paper");
        String[] tags=sky?new String[]{"茶馆","公会","斗技场"}:new String[]{"杉岚宿","云津里","白石镇"};
        for(int i=0;i<3;i++) center(5,54+i*101,tags[i],INK);
        return center(8,156,clip(title,258),RUST);
    }
    /** The same 17 px ticket as the map, inside a real 20 px button. Leave the focus border exposed. */
    static Component ticket(boolean small,String label,TextColor ink) {
        int w=small?92:141, text=width(label);
        if(text>w-21) return Component.text(label,CREAM);
        int x=(w-text)/2+3;
        return Component.empty().append(art(small?0xe419:0xe418)).append(space(x-w))
            .append(Component.text(label,ink).shadowColor(ShadowColor.none())).append(space(w-x-text));
    }
    /** The label and icon are part of the same focusable widget, inside its border. */
    static Component compact(String label,int theme,int icon) {
        if(width(label)>68)return Component.text(label,CREAM);
        int code=icon<16?0xe080+icon:0xe0b0+icon-16;
        var symbol=Component.text(Character.toString(code)).font(Key.key("qideng:companion"))
            .shadowColor(ShadowColor.none());
        int x=53-width(label)/2;
        return Component.empty().append(art(0xe470+theme)).append(space(4-97)).append(symbol)
            .append(space(x-18)).append(Component.text(label,CREAM).shadowColor(ShadowColor.shadowColor(0xff0b1625)))
            .append(space(96-x-width(label)));
    }
    public DialogBody body() {
        for(int i=0;i<rows.length;i++) rows[i]=rows[i].append(space(307-x[i]));
        return DialogBody.plainMessage(Component.join(net.kyori.adventure.text.JoinConfiguration.newlines(),rows),320);
    }
}
