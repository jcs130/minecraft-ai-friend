package city.qideng.guild;

import static city.qideng.guild.GuildRequest.*;

/** Pure input tests. No Bukkit, world files or live player needed. */
public final class GuildRequestTest {
    private static int checked;

    private static void expect(String id,GuildRequest wanted,String... lines) {
        for(String line:lines) {
            var got=GuildRequest.parse(id,line,false,false);
            if(got!=wanted) throw new AssertionError(id+" "+line+" -> "+got+", expected "+wanted);
            checked++;
        }
    }

    public static void main(String[] args) {
        for(String id:new String[]{"alia","qiyue","r01","linxi"}) {
            expect(id,CHAT,"你好","昨天怎么样？","我回来了","顺路过来看看你","接着说","然后呢","还有下文吗",
                "帮我捎个口信给闻潮","公会门口的樱花真好看","我不想接任务","不接委托，聊聊天吧",
                "听说你喜欢拍照","我在南岸看到了海鸥","我想跟你学唱歌","昨天那事","试炼塔怎么走");
            expect(id,COUNTER,"今天有什么委托","请问，有什么任务吗？","今天谁轮值","还有什么委托吗",
                "我还有什么委托","我来复命","你卖什么","今天缺什么","想买点东西");
            expect(id,LANTERNS,"接着说说归灯吧","七盏归灯");
            if(GuildRequest.parse(id,"我回来了！",true,false)!=RETURN
                || GuildRequest.parse(id,"然后呢",true,false)!=CHAT) throw new AssertionError(id);
        }
        expect("alia",COUNTER,"我想看看公会柜台","我想看看公会委托","我来交公会单","个人箱");
        expect("alia",ALBUM,"我的相册在哪","看看画廊");
        expect("alia",STUDIO,"我想拍张照","写日记");
        expect("alia",LANTERNS,"那封信呢");
        expect("alia",HARBOUR,"南岸现在缺什么","世界任务","参加雾礁讨伐");
        expect("qiyue",COUNTER,"我想参加试炼","试炼集合");
        expect("r01",PARCEL,"给你捎货来了","小票的事","捎货的事","小票办好了","捎个回执","我把托付办好了","有要捎去的吗");
        expect("r01",NEWS,"昨天的货怎么样了","昨天的货有下文吗","街巷新事","续闻");
        expect("r01",PARTNERS,"翻翻我们的合办簿","翻开合办簿");
        expect("r01",MEMORY,"上次的信后来呢","想看看以前的信","我想翻翻上次的信");
        expect("r01",LEARN,"我能跟你学手艺吗","我们能两家合办吗","我想学手艺","一起开工吗");
        String title="《少一拍的船谣》后来呢？";
        expect("r03",CHAT,title);
        if(GuildRequest.parse("r03",title,false,true)!=LEARN) throw new AssertionError("known title lost");
        System.out.println("PASS "+checked+" counter phrases, in-progress tasks and personal titles");
    }
}
