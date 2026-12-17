package city.qideng.guild;

import java.util.regex.Pattern;

/** Only an explicit request may take a sentence out of the normal resident conversation. */
enum GuildRequest {
    CHAT, COUNTER, RETURN, HARBOUR, STUDIO, ALBUM, LANTERNS, MEMORY, PARTNERS, LEARN, NEWS, PARCEL;

    private static final Pattern INTRO=Pattern.compile(
        "^(?:你好|您好|请问|麻烦你|能不能|可不可以|可以|帮我|给我|带我|请|我想|我要|我来|我能|想|今天|现在|最近|看看|看一下|查看|打开|翻开|翻翻|查一下)+");
    private static final Pattern END=Pattern.compile("[吗呢吧呀啊啦]+$");
    private static final Pattern JOB=Pattern.compile(
        "(?:我还|还|你这儿|你这里|这里|你|你们)?(?:有没有|有什么|有啥|有哪些|有|接个?|领个?|找个?|交个?)?(?:公会)?(?:委托|任务|差事|活儿?|工作机会)"
        +"|(?:你的|交|接)?公会单(?:是什么)?|复命|交差|任务进度|谁轮值|轮值|轮到谁|今日轮班|需要我帮什么忙");
    private static final Pattern SHOP=Pattern.compile(
        "(?:你|你这儿|这里)?(?:缺什么|缺啥|缺货|收购什么|卖什么|有什么货|有什么卖的)|买点东西|买东西|收购|货单|交货|买卖|交易板|收购清单");
    private static final Pattern EVENT=Pattern.compile(
        "世界任务|共建(?:潮汐里|新聚落)?|码头进度|(?:潮汐里|新聚落|南岸)(?:现在|还)?(?:缺什么|缺啥|进度|怎么共建|进展如何)"
        +"|(?:参加|加入)?(?:雾礁讨伐|野外首领|世界首领|讨伐雾礁|雾礁|引潮门)");

    static GuildRequest parse(String id,String line,boolean atStep,boolean knownTitle) {
        boolean clerk=id.equals("alia"), staff=clerk || id.equals("qiyue");
        String s=line.replaceAll("[\\s，,。！？!?、：:～~]+","");
        if(knownTitle && s.matches(".*(?:后来|下文|后续|接着读|再读|续读).*")) return LEARN;
        s=END.matcher(INTRO.matcher(s).replaceFirst("")).replaceFirst("");
        if(atStep && (s.equals("我回来了") || s.equals("继续任务") || s.equals("继续交差"))) return RETURN;
        if(EVENT.matcher(s).matches()) return HARBOUR;
        if(staff) {
            if(s.matches("拍照|拍张照|合影|自拍|写本?书|写日记|(?:留影)?手账|留影")) return STUDIO;
            if(s.matches("(?:我的)?(?:相册|照片|艺术长廊|画廊)(?:在哪儿?|在哪里)?")) return ALBUM;
            if(s.matches("研修簿?|试炼塔|登塔|爬塔|参加试炼|试炼报名|试炼集合|报名试炼")) return COUNTER;
        }
        if(clerk) {
            if(s.equals("那封信")) return LANTERNS;
            if(s.matches("(?:冒险者)?公会(?:柜台|业务|大厅)?|办事|个人箱|副本(?:列表)?|(?:我的)?(?:声望|等级)|怎么晋级")) return COUNTER;
        }
        if(s.matches("(?:继续|接着)?(?:说说|讲讲|读|看|听)?(?:七盏)?归灯")) return LANTERNS;
        if(s.matches("(?:旧信夹?|上次的信|上封信|以前的信)(?:后来)?")) return MEMORY;
        if(!staff && s.matches("(?:我们的)?合办簿")) return PARTNERS;
        if(s.matches("(?:我们能?)?(?:两家合办|合办单|一起开工)|(?:跟你)?学(?:手艺)?|手艺札|教我一手")) return LEARN;
        if(s.matches("续闻|街巷新事|昨天的货(?:怎么样了?|有下文)?")) return NEWS;
        if(!staff && s.matches("(?:给你)?捎货(?:来了|的事)?|捎个回执|有要捎去的|小票(?:的事|办好了)?|(?:我把)?(?:顺路)?托付(?:办好了)?")) return PARCEL;
        if(JOB.matcher(s).matches() || SHOP.matcher(s).matches()) return COUNTER;
        return CHAT;
    }
}
