package city.qideng.society;

import java.util.*;
import java.util.regex.Pattern;

/** A small public vocabulary. Likes never contain a raw sentence, contact details or a model guess. */
final class Taste {
    private Taste() {}
    enum Kind {
        COLOR("颜色|色彩|色调|哪种色", "蓝色 绿色 红色 白色 金色 黑色 紫色 粉色 青色 橙色 黄色 银色 灰色"),
        FOOD("吃|食物|点心|口味|饭菜", "面包 苹果 蘑菇汤 甜菜汤 兔肉煲 烤马铃薯 曲奇 饼干 米糕 新米 甜浆果 南瓜派 胡萝卜 西瓜 蛋糕 鱼"),
        DRINK("喝|饮料|饮品|饮子", "热茶 奶茶 绿茶 红茶 花茶 茶 牛奶 蜂蜜水 南瓜汁"),
        GARDEN("草木|植物|花草|什么花|哪种花|草药", "薄荷 草药 玫瑰 向日葵 矢车菊 枫叶 麦穗 樱花 花"),
        SKY("天气|季节", "下雨 雨天 晴天 下雪 雪天 雪 春天 夏天 秋天 冬天"),
        CRAFT("手艺|做什么|爱好|活动|消遣|兴趣", "织旗 读书 修桥 航海 钓鱼 画画 种地 探险 采矿 酿造 喝茶 讲故事 做饭"),
        OTHER("(?!)", "羊毛 小云 旗帜 染料 药水 留锅 桥 灯 旧船票 鞋 故事 晚钟 地图 羊 朋友 装备 换岗 指印 种子 水线 药材 线索 雾 书");
        final Pattern question;
        final List<String> choices;
        Kind(String prompt,String words) {
            question=Pattern.compile(prompt);
            choices=List.of(words.split(" "));
        }
    }
    private static final Pattern LIKE=Pattern.compile("我(?:现在|平时|最)?(?:喜欢|偏爱|爱吃|爱喝|爱)(.+)");
    private static final Pattern UNLIKE=Pattern.compile("我(?:现在|已经)?(?:不再|不)(?:喜欢|爱吃|爱喝|爱)(.+)");
    private static final Pattern SKIP=Pattern.compile("吗|什么|是不是|还是|谁|哪里|猜猜|并非|记得|记不记|哪种|可能|假如|如果|好像");
    private static final Pattern ASK=Pattern.compile("我(?:平时|最|以前)?(?:喜欢|爱吃|爱喝|爱|偏爱).{0,8}(?:什么|哪|啥|怎么|还记得)");
    private static Kind kind(String term) {
        for(var k:Kind.values()) if(k.choices.contains(term)) return k;
        return null;
    }
    private static String first(String clause) {
        String word="";
        int index=clause.length();
        for(var k:Kind.values()) for(String term:k.choices) {
            int at=clause.indexOf(term);
            if(at>=0 && (at<index || at==index && term.length()>word.length())) { index=at; word=term; }
        }
        return word;
    }
    private static void put(Map<Kind,List<String>> result,String term) {
        Kind k=kind(term);
        if(k==null) return;
        var terms=result.computeIfAbsent(k,ignored->new ArrayList<>());
        if(!terms.contains(term) && terms.size()<3) terms.add(term);
    }
    private static String join(Map<Kind,List<String>> terms) {
        return String.join("、",terms.values().stream().flatMap(List::stream).toList());
    }
    static String stated(String words,boolean positive) {
        var result=new EnumMap<Kind,List<String>>(Kind.class);
        var rule=positive?LIKE:UNLIKE;
        for(String sentence:words.split("[。；！？;!?]")) {
            boolean sameSubject=false;
            for(String fragment:sentence.split("[，,]|请你|能否|能不能|帮我|讲讲|说说|告诉|但是|不过")) {
                String part=fragment.strip();
                if(sameSubject && part.matches("^(也|还)(喜欢|爱吃|爱喝|爱|偏爱|不喜欢).*"))
                    part="我"+part.substring(1);
                sameSubject=false;
                if(SKIP.matcher(part).find()) continue;
                var m=rule.matcher(part);
                if(!m.find()) continue;
                sameSubject=true;
                for(String piece:m.group(1).split("和|以及|还有|、|也喜欢|还喜欢|又喜欢")) {
                    if(piece.contains("不喜欢") || piece.contains("不爱")) continue;
                    put(result,first(piece));
                }
            }
        }
        return join(result);
    }
    private static Map<Kind,List<String>> read(String terms) {
        var result=new EnumMap<Kind,List<String>>(Kind.class);
        for(String term:terms.split("、")) put(result,term);
        return result;
    }
    static String update(String previous,String learned,String removed) {
        var result=read(previous);
        for(String term:removed.split("、")) {
            Kind k=kind(term);
            if(k!=null && result.containsKey(k)) result.get(k).remove(term);
        }
        result.putAll(read(learned));
        return join(result);
    }
    /** Null for an unrelated question, an empty string if this particular preference is unknown. */
    static String requested(String words,String known) {
        if(!ASK.matcher(words).find()) return null;
        var facts=read(known);
        for(var k:Kind.values()) if(k.question.matcher(words).find())
            return String.join("、",facts.getOrDefault(k,List.of()));
        return join(facts);
    }
}
