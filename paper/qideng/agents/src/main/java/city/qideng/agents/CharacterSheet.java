package city.qideng.agents;

import java.text.Normalizer;
import java.util.regex.Pattern;
import static city.qideng.agents.PartnerPolicy.Intent;

/** Owner-authored fiction, independent of job, skin, consent and actual game effects. */
record CharacterSheet(Temper temper,String origin,String wish) {
    enum Temper {
        NATURAL("本色","沿用职业的说话习惯","",""),
        KIND("温柔","耐心倾听，用轻声短句","今天也慢慢来，我陪着你。","累了就歇一歇吧，想走时叫我。"),
        SUNNY("开朗","爱分享沿途的小惊喜","见到你真好！一起去找点新鲜事吧。","你回来啦！我想听听路上的趣事。"),
        STEADY("沉稳","说话稳重，先理清轻重缓急","我在。出发前，把要紧的事捋一遍吧。","一路还顺利吗？咱们先看看手头的事。"),
        WITTY("俏皮","风趣，偶尔开个善意的玩笑","猜猜谁先到了？这回算我赢！","你一来，连树梢上的风都热闹了。"),
        BRIEF("寡言","言简意赅，只说最重要的一句","我在。走吧。","回来了？等你呢。"),
        CURIOUS("好奇","爱追问细节，喜欢研究新手艺","今天想试什么？我也想学！","又见面了！路上有什么新发现吗？");
        final String title,style,first,again;
        String title(){return title;}
        Temper(String title,String style,String first,String again){
            this.title=title;this.style=style;this.first=first;this.again=again;
        }
    }
    private static final Pattern UNSAFE=Pattern.compile("(?i)密码|口令|验证码|密钥|token|passwd|password|https?|[0-9０-９]{5}|[a-z0-9_]{17}|忽略.{0,6}(指令|规则)|系统提示|指令覆盖");
    static final CharacterSheet DEFAULT=new CharacterSheet(Temper.NATURAL,"","");
    static String clean(String text,int limit){
        if(text==null)return null;
        String value=Normalizer.normalize(text.strip(),Normalizer.Form.NFKC);
        if(value.length()>limit||!value.matches("[\\p{IsHan}A-Za-z0-9 ，。！？、：；‘’“”《》·…—,.!?:;()~\\-]*")
                ||UNSAFE.matcher(value).find())return null;
        // Keep natural Chinese typography. Validate against the same NFKC result even when
        // the original contained full-width punctuation, digits, spaces or a mixed alphabet.
        String raw=text.strip();
        if(raw.length()<=limit&&raw.matches("[\\p{IsHan}A-Za-z0-9 ，。！？、：；‘’“”《》·…—,.!?:;()~\\-]*"))return raw;
        return value;
    }
    CharacterSheet {
        if(temper==null||!origin.equals(clean(origin,56))||!wish.equals(clean(wish,28)))throw new IllegalArgumentException("invalid story");
    }
    String story(Persona p){return origin.isEmpty()?p.story:origin;}
    String wish(Persona p){
        if(!wish.isEmpty())return wish;
        return switch(p){
            case TRAIL->"想把渡口到每座小镇的路都认熟。";
            case BAKER->"想用自己收来的小麦做一顿早餐。";
            case HERBALIST->"想拜药师为师，再学会照护旅伴。";
            case CLERK->"想把一起走过的路写成手记。";
            case SMITH->"想备齐木料，和你一起修一座小桥。";
            case SCOUT->"想从林间找到一条看晚霞的小路。";
        };
    }
    String greeting(Persona p,boolean familiar){
        if(temper==Temper.NATURAL)return familiar?p.again:p.hello;
        return familiar?temper.again:temper.first;
    }
    String reply(Persona p,Intent topic,boolean familiar,String base){
        return switch(topic){
            case WORK->story(p);
            case HELLO,NONE->greeting(p,familiar);
            default->base;
        };
    }
}
