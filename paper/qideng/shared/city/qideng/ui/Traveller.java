package city.qideng.ui;

import java.util.*;
import net.kyori.adventure.key.Key;
import net.kyori.adventure.text.*;
import net.kyori.adventure.text.format.*;
import org.bukkit.Bukkit;
import org.bukkit.entity.Player;

/** Only the server's optional font. Names, state and button text always remain native components. */
public final class Traveller {
    private static final Key FONT=Key.key("qideng:companion");
    private static final TextColor GOLD=TextColor.color(0xffdb94),WHITE=TextColor.color(0xfff1d7),
        JADE=TextColor.color(0x9cebcf),MIST=TextColor.color(0xc0d5e7);
    private static final ShadowColor SHADE=ShadowColor.shadowColor(0xff0b1625);
    private Traveller(){}
    public static boolean loaded(Player p){
        var society=Bukkit.getPluginManager().getPlugin("QidengSociety");
        return society!=null&&society.isEnabled()&&p.getMetadata(Painted.LOADED).stream()
            .anyMatch(v->v.getOwningPlugin()==society&&v.asBoolean());
    }
    private static Component art(int code){
        return Component.text(Character.toString(0xe000+code),NamedTextColor.WHITE)
            .font(FONT).shadowColor(ShadowColor.none());
    }
    private static Component pad(int dx){
        if(dx< -352||dx>352)throw new IllegalArgumentException("invalid panel coordinate");
        return art(0x400+dx);
    }
    private static Component text(String line,TextColor color){
        return Component.text(line,color).shadowColor(SHADE);
    }
    private static final class Row {
        final TextComponent.Builder body=Component.text();
        int pen;
        Row at(int x){if(x!=pen)body.append(pad(x-pen));pen=x;return this;}
        Row draw(int glyph,int advance){body.append(art(glyph));pen+=advance;return this;}
        Row wide(int left){return draw(left,153).at(pen-1).draw(left+1,153);}
        Row write(String s,TextColor color){body.append(text(s,color));pen+=Desk.width(s);return this;}
        Component line(){return at(304).body.build();}
    }

    /** Inventory labels are painted between the game's base and the actual items. No slot moves. */
    public static Component bag(Player p,String title,int job,int mode,int bond,int portrait){
        if(!loaded(p))return Component.text(title);
        return new Row().at(-72).wide(0x30)
            .at(-70).draw(0x32,61).at(170).draw(0x33,61)
            .at(-65).draw(portrait>=0?0xd0+portrait:0x18+job,portrait>=0?50:job==0?48:49)
            .at(-70).draw(0x40+job,61).at(-70).draw(0x50+mode,61)
            .at(-70).draw(0x60+Math.clamp(bond,0,7),61).at(0)
            .write(title,WHITE).body.build();
    }
    public static Component button(String label,int theme,int icon){return button(label,theme,icon,-1);}
    public static Component button(String label,int theme,int icon,int portrait){
        if(Desk.width(label)>104)return text(label,WHITE);
        int code=icon<16?0x80+icon:0xb0+icon-16;
        Row row=new Row().draw(0x70+theme,144);
        if(portrait>=0)row.at(3).draw(0xe0+portrait,17);
        else row.at(5).draw(code,14);
        row.at(77-Desk.width(label)/2).write(label,WHITE);
        return row.at(143).body.build();
    }
    private static Component aligned(int left,String s,TextColor ink){
        return new Row().at(left).write(s,ink).line();
    }
    private static Component card(Component start,int left,int height,String... words){
        var rows=new ArrayList<Component>();
        rows.add(start);
        for(int i=0;i<words.length;i++){
            String value=words[i];
            // A wide custom font, a long name or a long translation may need native wrapping.
            if(Desk.width(value)>282-left||value.indexOf('\n')>=0)return null;
            rows.add(aligned(left,value,switch(i){case 0->WHITE;case 1->GOLD;case 2->JADE;case 3->WHITE;default->MIST;}));
            rows.add(pad(304));
        }
        if(rows.size()>height)return null;
        while(rows.size()<height)rows.add(pad(304));
        return Component.join(JoinConfiguration.newlines(),rows);
    }
    public static Component profile(int job,int portrait,String name,String profession,String summary,String plan,String hint){
        var header=new Row().wide(job*2).at(9).draw(portrait>=0?0xc0+portrait:0x10+job,portrait>=0?84:job==0?81:82).line();
        return card(header,106,11,name,profession,summary,plan,hint);
    }
    public static Component biography(Component header,String story,String wish,String credit){
        if(header==null)return null;
        var past=Desk.split("来历   "+story,281);
        String hope="心愿   "+wish;
        if(past.size()>2||Desk.width(hope)>281||Desk.width(credit)>281)return null;
        var rows=new ArrayList<Component>();
        rows.add(header);
        rows.add(new Row().wide(0x22).line());
        for(int i=0;i<2;i++)rows.add(i<past.size()?aligned(12,past.get(i),WHITE):pad(304));
        rows.add(pad(304));
        rows.add(aligned(12,hope,JADE));
        rows.add(aligned(12,credit,MIST));
        rows.add(pad(304));
        return Component.join(JoinConfiguration.newlines(),rows);
    }
    public static Component tryOn(int index,String label,String story,String palette,String back,String hint){
        var header=new Row().wide(0x20).at(8).draw(0x90+2*index,49).at(61).draw(0x91+2*index,49).line();
        return card(header,132,12,label,story,palette,back,hint);
    }
}
