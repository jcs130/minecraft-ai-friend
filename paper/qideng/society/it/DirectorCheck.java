package city.qideng.society;

import java.nio.file.*;
import java.sql.*;
import java.time.*;
import java.util.*;
import java.util.concurrent.TimeUnit;
import java.util.logging.*;
import static city.qideng.society.Brain.*;
import static city.qideng.society.Brain.Act.*;
import static city.qideng.society.Diary.*;
import static city.qideng.society.Cast.Person;

/** A simulated calendar, a real disposable SQLite database and the packaged town roster. */
public final class DirectorCheck {
    private static final Instant BEFORE=Instant.parse("2030-02-28T20:59:59.999Z");
    private static final Instant DAWN=BEFORE.plusMillis(1);
    private static final Instant TOMORROW=DAWN.plus(Duration.ofDays(1));
    private static final String SECRET="不应出现在编剧档案";
    private static Map<String,Person> roster() throws Exception {
        Map<String,Person> people=new LinkedHashMap<>();
        try(var stream=DirectorCheck.class.getResourceAsStream("/people.yml")) {
            String data=new String(Objects.requireNonNull(stream).readAllBytes(),java.nio.charset.StandardCharsets.UTF_8);
            for(String row:data.lines().map(String::trim).filter(v->v.startsWith("- \"")).toList()) {
                String[] c=row.substring(3,row.length()-1).split("[|]");
                people.put(c[0],new Person(c[0],c[0],c[1],c[2],c[3],c[4],c[5],c[6],c[7],c[8],1,2,people.size(),c[0]));
            }
        }
        assert people.size()==34;
        var islands=List.of("linxi","vera","suli","mia","barton","allen");
        for(int i=0;i<islands.size();i++) {
            String key=islands.get(i);
            people.put(key,new Person(key,key,key,"守岗","浮空岛","稳重","旧事","旧愿",islands.get(i^1),
                "地标",1,2,people.size(),key));
        }
        return people;
    }
    private static void pair(Diary d,String a,String b,String topic,int visits,Instant seen,boolean help) {
        String first=help?"收到白羊毛六团":"捎了信";
        String answer=help?"为锦书备了六团白羊毛":"捎了信";
        d.record(Map.of(new Key(a,"a:"+b),new Bond(visits,help?1:0,topic,"",first,"",seen.toEpochMilli()),
            new Key(b,"a:"+a),new Bond(visits,help?1:0,topic,"",answer,"",seen.toEpochMilli())));
    }
    private static void verifyDisk(Path dir,int count,long day) throws Exception {
        try(var db=DriverManager.getConnection("jdbc:sqlite:"+dir.resolve("diary.sqlite"));
            var st=db.createStatement();var q=st.executeQuery("SELECT day,count(*) FROM chapters GROUP BY day")) {
            assert q.next() && q.getLong(1)==day && q.getInt(2)==count && !q.next();
        }
    }
    private static void trigger(Path dir,boolean fail) throws Exception {
        try(var db=DriverManager.getConnection("jdbc:sqlite:"+dir.resolve("diary.sqlite"));var st=db.createStatement()) {
            st.execute(fail?"CREATE TRIGGER fail BEFORE INSERT ON chapters WHEN NEW.actor='r02' "
                +"BEGIN SELECT RAISE(ABORT,'fixture write fault'); END":"DROP TRIGGER fail");
        }
    }
    private static void dailyActions(Director director,Map<String,Person> people) {
        var walker=people.get("r01"); var shop=people.get("s00"); var worker=people.get("flag");
        Set<Act> able=EnumSet.of(neighbor,letter,visit,shelter,market,inspect,trade);
        assert director.routine(walker,1000,false,able)==letter;
        assert director.routine(walker,3000,false,able)==market;
        assert director.routine(walker,8999,true,able)==shelter;
        assert director.routine(walker,9000,false,able)==neighbor;
        assert director.routine(walker,12000,false,able)==shelter;
        assert director.routine(shop,8000,false,able)==trade;
        assert director.routine(worker,5000,false,able)==inspect;
        assert director.routine(worker,12000,false,able)==null;
        assert director.routine(worker,23000,false,able)==visit;
        assert director.routine(worker,25000,false,Set.of(chat))==null;
        assert Director.mailInterval(15000,11000)==15000 && Director.mailInterval(15000,19000)==60000;
        var route=new Input(walker,Mode.ROUTINE,"","", "","",Bond.FIRST,"","",Set.of(shelter));
        assert Director.script(route).action()==shelter && !Director.script(route).local();
        var shareRequest=new Input(people.get("sheep"),Mode.REPLY,"锦书","锦书","","",Bond.FIRST,"","",Set.of(share,chat));
        assert Director.script(shareRequest).action()==share;
        var open=new Input(walker,Mode.OPEN,"闻潮","闻潮","","",Bond.FIRST,"","",Set.of(chat,greet));
        assert Director.script(open).reply().contains("把晾好的薄荷带给你");
        var memory=new Bond(2,0,"薄荷",SECRET,"见了面","",1);
        var response=new Input(people.get("r02"),Mode.REPLY,"木槿","木槿","","薄荷"+SECRET,memory,"","",Set.of(chat));
        assert Director.script(response).reply().contains("上回说起薄荷") && !Director.script(response).reply().contains(SECRET);
        try(var brain=new Brain(false,Map.of())) {
            var answers=new ArrayList<Decision>();
            for(var turn:List.of(route,open,response)) assert brain.submit(turn,answers::add);
            assert answers.isEmpty() && brain.idle();
            brain.drain();
            assert answers.stream().map(Decision::action).toList().equals(List.of(shelter,greet,chat));
            assert brain.status().contains("local=0 fallback=0 scripts=3 queue=0");
        }
    }
    public static void main(String[] args) throws Exception {
        if(!DirectorCheck.class.desiredAssertionStatus()) throw new IllegalStateException("enable assertions");
        var cast=roster();
        var p=cast.get("r01"); var s=cast.get("suli");
        var path=Path.of(args[0]);
        var log=Logger.getAnonymousLogger();
        log.setLevel(Level.OFF); // one injected error below
        long first=LocalDate.of(2030,2,28).toEpochDay();
        assert Director.day(BEFORE)==first && Director.day(DAWN)==first+1;
        for(var role:cast.values()) {
            assert !Errands.goal(role,true).equals(role.wish()) && !Errands.goal(role,false).equals(role.wish());
            assert !Errands.goal(role,false).equals(Errands.goal(role,true));
        }
        try(var d=new Diary(path,log)) {
            var initial=new Director(cast,d,BEFORE);
            assert initial.status().contains("directorProfiles=40") && initial.goal(p).equals(p.wish());
            dailyActions(initial,cast);
            // Actual, bilateral contacts, a private visitor and deliberately incomplete evidence.
            pair(d,"r01","r02","薄荷",1,BEFORE,false);
            pair(d,"suli","mia","热茶",1,BEFORE,false);
            pair(d,"flag","sheep","羊毛",1,BEFORE,true);
            pair(d,"r05","r12",SECRET,1,BEFORE,false); // different areas
            pair(d,"r07","r08",SECRET,1,BEFORE,false); // unknown topic
            var privateVisit=new Bond(5,0,SECRET,SECRET,"见了面",SECRET,BEFORE.toEpochMilli());
            d.record(Map.of(new Key("r01","p:synthetic"),privateVisit,new Key("r03","a:r04"),privateVisit));
            assert initial.refresh(BEFORE)==0 && !initial.chapter(p).contains("闻潮");
        }
        verifyDisk(path,40,first);
        trigger(path,true);
        try(var d=new Diary(path,log)) {
            var draft=new Director(cast,d,DAWN);
            assert !d.forget("p:nobody").get(10,TimeUnit.SECONDS);
            assert d.state().equals("failed");
            verifyDisk(path,40,first); // the failing batch changed no row on disk
            trigger(path,false);
            d.retry();
            assert d.forget("p:nobody").get(10,TimeUnit.SECONDS);
            assert d.state().equals("ok");
            assert draft.refresh(DAWN)==0;
            assert draft.chapter(p).contains("闻潮") && draft.chapter(p).contains("薄荷");
            assert draft.chapter(s).contains("mia") && draft.chapter(s).contains("热茶");
            assert draft.chapter(cast.get("sheep")).contains("交接过六团白羊毛");
            assert draft.goal(cast.get("flag")).contains("白线");
            assert draft.goal(p).equals(Errands.goal(p,true));
            assert draft.routine(p,1000,false,Set.of(letter,neighbor))==neighbor;
            assert draft.routine(p,1000,false,Set.of(letter))==letter;
            assert d.page("r03").visits()==0 && d.page("r05").visits()==0;
            assert d.page("r07").topic().equals("近况");
            for(var role:cast.values()) {
                assert !draft.context(role,4500).contains(SECRET) && !d.page(role.id()).toString().contains(SECRET);
                assert !draft.goal(role).contains(SECRET);
            }
            assert d.get(p.id(),"p:synthetic").interest().equals(SECRET);
            var mail=new Input(draft.today(s),Mode.OPEN,"米娅","米娅","","",Bond.FIRST,"","",Set.of(letter,decline));
            var letterLine=Director.script(mail);
            assert !letterLine.local() && letterLine.action()==letter && letterLine.reply().contains(draft.goal(s));
            pair(d,"r01","r02","旧船票",2,DAWN.plusSeconds(2),false);
        }
        verifyDisk(path,40,first+1);
        try(var d=new Diary(path,log)) {
            var restarted=new Director(cast,d,DAWN.plusSeconds(5));
            assert restarted.status().contains("directorBatches=0");
            assert restarted.chapter(p).contains("薄荷") && !restarted.chapter(p).contains("旧船票");
            assert restarted.refresh(BEFORE)==0;
            assert restarted.refresh(TOMORROW)==40 && restarted.refresh(TOMORROW)==0;
            assert restarted.chapter(p).contains("旧船票") && restarted.goal(p).equals(p.wish());
            assert restarted.chapter(s).contains("热茶") && restarted.goal(s).equals(Errands.goal(s,false));
            var old=d.page(p.id());
            assert d.forget("p:synthetic").get(10,TimeUnit.SECONDS);
            assert old.equals(d.page(p.id())) && d.get(p.id(),"p:synthetic").equals(Bond.FIRST);
            assert restarted.refresh(TOMORROW.plus(Duration.ofDays(21)))==40;
            assert restarted.status().contains("directorBatches=2");
            assert d.page(p.id()).visits()==2; // no synthetic catch-up exchanges
        }
        verifyDisk(path,40,first+23);
        System.out.println("PASS 40 profiles, 80 errands, scheduled actions, named contacts, privacy, restart, rollback and recovery");
    }
}
