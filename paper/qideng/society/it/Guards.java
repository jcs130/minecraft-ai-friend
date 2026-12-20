package city.qideng.society;

import java.nio.file.Path;
import java.util.*;
import java.util.concurrent.TimeUnit;
import java.util.logging.Logger;
import static city.qideng.society.Brain.*;
import static city.qideng.society.Diary.*;

/** Standalone, no game server, player or model. Run via society/check.py. */
public final class Guards {
    private static void reject(Runnable call) {
        try { call.run(); }
        catch(RuntimeException expected) { return; }
        throw new AssertionError("unexpected success");
    }
    public static void main(String[] args) throws Exception {
        if(!Guards.class.desiredAssertionStatus()) throw new IllegalStateException("enable assertions");
        var person=new Cast.Person("r01","r01","木槿","药师","云津里","温和","药师的故事","看薄荷","r02","sage",1,2,0,"suli");
        assert likes("我喜欢蓝色，请你讲讲薄荷的故事。").equals("蓝色");
        assert likes("我喜欢面包和薄荷").equals("面包、薄荷");
        assert likes("我爱吃面包，朋友也喜欢苹果").equals("面包");
        assert likes("我喜欢蓝色。也喜欢红色").equals("蓝色");
        String old="蓝色";
        var several=Taste.update(old,likes("我爱吃面包，也喜欢苹果"),"");
        assert several.equals("蓝色、面包、苹果");
        assert Taste.requested("还记得我喜欢什么颜色吗",several).equals(old);
        assert Taste.requested("平时我爱吃什么",several).equals("面包、苹果");
        assert Taste.requested("你记得我爱喝什么吗",several).isEmpty();
        assert Taste.update(several,likes("我现在喜欢绿色"),"").equals("绿色、面包、苹果");
        assert Taste.update(several,"",Taste.stated("我不喜欢红色",false)).equals(several);
        assert Taste.update(several,"",Taste.stated("我不再喜欢蓝色了",false)).equals("面包、苹果");
        for(String x:List.of("我不喜欢红色","你还记得我喜欢蓝色吗","猜猜我喜欢什么","我喜欢什么颜色"))
            assert likes(x).isEmpty():x;
        for(String x:List.of("","/me","@someone","https://example.org","密码","1".repeat(8),"a\nb","§c","木".repeat(81)))
            assert !acceptable(x);
        var bond=Bond.FIRST.note("薄荷","蓝色","走进棚下",false,"");
        var question=new Input(person,Mode.PLAYER,"旅人","闻潮","白天","我喜欢什么颜色",bond,"","",Set.of(Act.chat));
        assert parse(question,"{\"action\":\"chat\",\"reply\":\"蓝色。\"}").local();
        for(String invalid:List.of(
            "{\"action\":\"chat\",\"reply\":\"红色。\"}",
            "{\"action\":\"share\",\"reply\":\"蓝色。\"}",
            "{\"action\":\"chat\",\"reply\":\"蓝色。\",\"target\":\"r02\"}",
            "{\"action\":\"op\",\"reply\":\"蓝色。\"}",
            "{\"action\":\"chat\",\"reply\":\"蓝色。/give\"}",
            "{\"action\":\"chat\",\"reply\":123}"))
            reject(()->parse(question,invalid));
        assert fallback(question).reply().contains("蓝色");
        var inn=new Cast.Person("suli","suli","苏璃","店主","浮空岛","热心","茶凉得快。","分一份松饼","mia","茶盏",1,2,35,"suli");
        assert inn.island() && !inn.dock() && !inn.shop() && !inn.walker();
        var personal=new Input(inn,Mode.PLAYER,"访客","米娅","茶馆","我喜欢什么颜色",bond,"","",Set.of(Act.chat,Act.greet));
        assert parse(personal,"{\"action\":\"chat\",\"reply\":\"你喜欢蓝色。\"}").action()==Act.chat;
        assert fallback(personal).reply().contains("蓝色");
        for(String lie:List.of("发给你十枚灯币","已完成委托","奖励已到账","得到１２点经验","已转账","已支付","赠你三颗星徽"))
            reject(()->parse(personal,"{\"action\":\"chat\",\"reply\":\"蓝色。"+lie+"\"}"));
        var point=new Input(inn,Mode.PLAYER,"访客","米娅","茶馆","米娅在哪",Bond.FIRST,"","",Set.of(Act.point));
        assert fallback(point).action()==Act.point;
        assert parse(point,"{\"action\":\"point\",\"reply\":\"公会在那边。\"}").action()==Act.point;
        reject(()->parse(point,"{\"action\":\"share\",\"reply\":\"这就去。\"}"));
        for(var mode:List.of(Mode.OPEN,Mode.REPLY)) {
            var mail=new Input(inn,mode,"米娅","米娅","茶馆","",Bond.FIRST,"","",Set.of(Act.letter,Act.decline));
            assert fallback(mail).action()==Act.letter && !fallback(mail).reply().contains("蓝色");
            reject(()->parse(mail,"{\"action\":\"point\",\"reply\":\"这就去。\"}"));
            reject(()->parse(mail,"{\"action\":\"letter\",\"reply\":\"已发放。\"}"));
        }
        System.out.println("PASS island identities, service claims, gestures and letters");
        reject(()->new Brain(false,Map.of("r01","https://localhost/")));
        System.out.println("PASS private input, clause extraction, allowed decision and recall checks");

        var path=Path.of(args[0]);
        var logger=Logger.getAnonymousLogger();
        var left=new Key("flag","a:sheep");
        var right=new Key("sheep","a:flag");
        var guest=new Key("r01","p:synthetic");
        var second=new Key("s00","p:other");
        try(var db=new Diary(path,logger)) {
            for(int i=1;i<=300;i++) {
                db.record(Map.of(left,db.get("flag","a:sheep").note("羊毛","","收到白羊毛六团",true,"织旗"),
                    right,db.get("sheep","a:flag").note("羊毛","","为锦书备了六团白羊毛",true,"织旗"),
                    guest,bond,second,bond));
            }
            var otherActor=new Key("r02",guest.peer());
            db.record(Map.of(otherActor,bond));
            assert db.forget(guest.peer(),guest.actor()).get(15,TimeUnit.SECONDS);
            assert db.get("r02",guest.peer()).equals(bond);
            assert db.get("r01",guest.peer()).equals(Bond.FIRST);
            assert db.forget(guest.peer()).get(15,TimeUnit.SECONDS);
            assert db.size()==3 && db.state().equals("ok");
        }
        try(var db=new Diary(path,logger)) {
            assert db.get("flag","a:sheep").favors()==300 && db.get("sheep","a:flag").visits()==300;
            assert db.get("r01",guest.peer()).equals(Bond.FIRST);
            assert db.get("s00",second.peer()).equals(bond);
            assert db.size()==3;
        }
        System.out.println("PASS 300 paired updates, erasure barrier, independent peer and durable restart");
    }
}
