package city.qideng.society;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

/** Run from paper/qideng, with the compiled society JAR. No server or player data. */
public final class LessonCheck {
    private static void check(boolean ok, String message) {
        if(!ok) throw new AssertionError(message);
    }

    private static void fit(String key, String text, int limit) {
        check(!text.isBlank() && text.length()<=limit && text.lines().count()==1, key+" "+text);
    }

    private static void add(Map<String,Cast.Person> people, String key, String name, String district) {
        var x=new Cast.Person(key,key,name,"",district,"","","","","",0,0,people.size(),key);
        check(people.putIfAbsent(key,x)==null,"duplicate "+key);
    }

    public static void main(String[] args) throws Exception {
        var people=new LinkedHashMap<String,Cast.Person>();
        for(String row:Files.readAllLines(Path.of("society/src/main/resources/people.yml"))) {
            String line=row.trim();
            if(!line.startsWith("- \"")) continue;
            String[] fields=line.substring(3,line.length()-1).split("[|]");
            add(people,fields[0],fields[1],fields[3]);
        }
        check(people.size()==34,"ground roster");
        for(String row:Files.readAllLines(Path.of("cloud/src/main/resources/config.yml"))) {
            String line=row.trim();
            if(line.matches("npc_[a-z]+:")) add(people,line.substring(4,line.length()-1),"","浮空岛");
        }
        check(people.size()==40,"combined roster");
        for(var x:people.values()) {
            var skill=Lessons.skill(x);
            var quest=Lessons.quest(x);
            check(!skill.title().equals("街坊问候") && !quest.title().equals("灯河见闻"),"fallback "+x.key());
            for(var card:List.of(skill,quest)) {
                fit(x.key(),card.title(),7);
                fit(x.key(),card.subtitle(),14);
                check(card.lines().size()==4,x.key()+" body");
                for(String line:card.lines()) fit(x.key(),line,18);
                fit(x.key(),card.guidance(),16);
            }
        }
        String source=Files.readString(Path.of("frontier/src/main/java/city/qideng/frontier/Villages.java"));
        var products=Pattern.compile("new Artisan[(]\"([^ ]+) · [^\"]+\", Material[.][A-Z_]+, \"([^\"]+)\"[)]").matcher(source);
        int i=0;
        while(products.find()) {
            var x=people.get("s"+(i/5)+(i%5));
            check(x.name().equals(products.group(1)) && Lessons.skill(x).title().equals(products.group(2)),x.key());
            check(String.join("",Lessons.quest(x).lines()).contains(products.group(2)),"collection "+x.key());
            i++;
        }
        check(i==15,"local products");
        System.out.println("PASS 40 skills, 40 quest cards, 15 shop products");
    }
}
