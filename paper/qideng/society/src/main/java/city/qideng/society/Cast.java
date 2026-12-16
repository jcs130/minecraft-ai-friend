package city.qideng.society;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.zip.CRC32;
import org.bukkit.configuration.file.YamlConfiguration;
import org.bukkit.entity.Villager;

/** Authored identities live outside transient Minecraft bodies. A worker's house owns the identity. */
final class Cast {
    record Person(String id,String key,String name,String job,String district,String nature,String story,String wish,
                  String friend,String emblem,int coat,int trim,int index,String voice) {
        boolean shop() { return key.matches("s[0-2][0-4]"); }
        boolean walker() { return key.matches("r[0-9]{2}"); }
        boolean island() { return district.equals("浮空岛"); }
        boolean clerk() { return id.equals("alia") || id.equals("qiyue"); }
        boolean companion() { return district.equals("同行伙伴"); }
        String attire() { return companion()&&emblem.matches("x[0-9a-f]{15}")?emblem:key; }
        boolean dock() { return !companion() && !clerk() && !shop() && !walker() && !island(); }
        String title() { return name+" · "+job; }
        boolean distant() { return !id.equals(key); }
    }
    final Map<String,Person> people=new LinkedHashMap<>();
    final Map<String,Person> directory=new LinkedHashMap<>();
    Cast(Society plugin) throws IOException {
        var config=new YamlConfiguration();
        try(var stream=plugin.getResource("people.yml")) {
            if(stream==null) throw new IOException("missing people");
            config.load(new InputStreamReader(stream,StandardCharsets.UTF_8));
        } catch(org.bukkit.configuration.InvalidConfigurationException e) { throw new IOException(e); }
        Set<String> names=new HashSet<>(),emblems=new HashSet<>();
        for(String line:config.getStringList("people")) {
            String[] a=line.split("[|]",-1);
            if(a.length!=12 || !a[0].matches("[a-z0-9]{2,8}") || !names.add(a[1]) || !emblems.add(a[8])
                    || !a[11].matches("male|female")) throw new IOException("invalid actor");
            var colors=a[9].split(" ");
            var p=new Person(a[0],a[0],a[1],a[2],a[3],a[4],a[5],a[6],a[7],a[8],
                    Integer.parseInt(colors[3],16),Integer.parseInt(colors[5],16),people.size(),a[0]);
            if(people.put(p.key,p)!=null) throw new IOException("duplicate actor");
        }
        if(people.size()!=34) throw new IOException("incomplete cast");
        directory.putAll(people);
        for(var p:people.values()) if(!people.containsKey(p.friend) || p.friend.equals(p.id))
            throw new IOException("unresolved friend");
    }

    static int x(Person p) {
        int town=p.key.charAt(1)-'0', slot=p.key.charAt(2)-'0';
        return (town==0?0:town==1?-112:112)+(slot==3?0:slot==0||slot==2?-16:16);
    }
    static int z(Person p) { return p.key.charAt(2)<'2'?18:46; }

    Person merchant(Villager body,String house,String registered) {
        if(house==null || registered==null) return null;
        Person selected=null;
        for(String tag:body.getScoreboardTags()) if(tag.matches("qd_worker_[0-2]_[0-4]")) {
            if(selected!=null) return null;
            selected=people.get("s"+tag.charAt(10)+tag.charAt(12));
        }
        if(selected==null || !selected.name.equals(registered)) return null;
        var p=selected;
        if(house.equals(x(p)+":"+z(p))) return p;
        // A different Frontier cell uses the same trades. Do not let repeated templates share diaries.
        if(!house.matches("-?[0-9]{1,8}:-?[0-9]{1,8}")) return null;
        var hash=new CRC32();
        hash.update((p.key+"@"+house).getBytes(StandardCharsets.UTF_8));
        int n=(int)(hash.getValue() & 0x7fffffffL);
        String first="桑桐岑郁凌赵暮徐杨萧韩唐".substring(n%12,n%12+1);
        String tail="月枝禾言芦秋松川平渡霞泉".substring(n/12%12,n/12%12+1);
        String place="澄青晓云杉南东碧柳鸣谷星".charAt(n/144%12)+""+"川岸桥岭溪渡谷湾原浦岬坞".charAt(n/1728%12);
        return new Person(p.key+"_"+house.replace(':','_'),p.key,first+tail,p.job,place+"分铺",
            p.nature,"从"+place+"来到远镇，学的是"+p.name+"一门的手艺。这间铺子开在路标 "+house+" 旁。",
            "结识路过的行人，打听"+place+"的消息","",p.emblem,p.coat^(n&0x3f3f3f),p.trim,p.index,p.voice+"_"+Integer.toHexString(n));
    }
}
