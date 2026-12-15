package org.qiandengji.hudpilot;

import java.util.*;
import static org.qiandengji.hudpilot.SkyRole.*;

/** A deterministic first tier. Adapters can rank offered plans, never author commands or grant rewards. */
final class IslandMind {
    enum Intent { WHO, AGAIN, GREET, TRAVEL, TEA, STARS, GUILD, FORGE, COURT, PROFILE, MONEY, NEXT, STORY, CARE, THANKS, OTHER }
    record Scene(int coins,int badges,int feeds,int bond,int elo,int claims,int bonus,int training,
                 boolean blessed,boolean night,String pending,boolean canClaim,String duty,boolean full) {}
    record Plan(String words,String task, SkyRole contact) {}
    private static boolean has(String q,String... words) {
        for(String word:words) if(q.contains(word)) return true;
        return false;
    }

    static Intent intent(String q) {
        if(has(q,"刚才","继续","之前","上次","还记得","然后呢")) return Intent.AGAIN;
        if(has(q,"你是谁","叫什么","介绍你","你是干","自我介绍","身份","你是哪位")) return Intent.WHO;
        if(has(q,"讲个","故事","喜欢什么","你喜欢","在忙","聊聊","传说","说说云城","说说云晨","谈谈栖灯","谈谈七灯")) return Intent.STORY;
        if(has(q,"难过","不开心","好累","有点累","孤单","伤心","陪我","紧张","打不过","怕输")) return Intent.CARE;
        if(has(q,"谢谢","再见","晚安","多谢","拜拜")) return Intent.THANKS;
        if(has(q,"回去","回家","返程","回城","迷路","离岛","怎么回","下岛","去哪","我是新手","怎么走","入口","怎么去","带路")) return Intent.TRAVEL;
        if(has(q,"灯币","星徽","赚钱","挣钱","余额","钱不够","没钱")) return Intent.MONEY;
        if(has(q,"委托","委拖","任务","领奖","交单","公会","工会","米娅","米亚")) return Intent.GUILD;
        if(has(q,"茶","吃","喝","喂","松饼","蛋糕","苏璃","苏黎","苏丽","点心")) return Intent.TEA;
        if(has(q,"祝福","赐福","星象","祈愿","观星","星运","祈福")) return Intent.STARS;
        if(has(q,"锻造","打铁","装备","配装","护甲","武器","工坊","巴顿","打造")) return Intent.FORGE;
        if(has(q,"擂台","守卫","挑战","斗技","格挡","攻击","裁判","切磋","训练","艾伦","爱伦")) return Intent.COURT;
        if(has(q,"档案","纱织","伙伴","羁绊","好感","图鉴","薇拉","维拉","符文")) return Intent.PROFILE;
        if(has(q,"建议","该做","下一步","推荐","做什么","帮忙","怎么玩","指引","怎么开始")) return Intent.NEXT;
        if(q.isBlank() || has(q,"你好","您好","早上好","晚上好","嗨","在吗","哈喽")) return Intent.GREET;
        return Intent.OTHER;
    }

    private static Plan job(SkyRole r,Scene s) {
        return switch(r) {
            case LINXI -> new Plan(s.night?"夜里跟着灯走。迷路就先回星泉广场。":"沿南桥往北走就是星泉。用罗盘也能直接去各家店。","warp",r);
            case SULI -> s.full ? new Plan("今天分享已经够啦，别再花钱了。明天我再留一壶。","profile",r)
                    : s.coins<5 ? new Plan("先把钱袋收好，去找米娅看看有没有能领的单子。","commissions",MIA)
                    : new Plan("今天已分享"+s.feeds+"次。"+(s.coins>=10?"十枚灯币的云雾红茶，正好分两杯。":"松饼只要五枚灯币，掰一半给纱织吧。"),"tea",r);
            case VERA -> new Plan("纱织的羁绊是"+s.bond+"级。"+(s.blessed?
                    "已有赐福，重新祈愿会覆盖它。":"观瀑亭的星图亮了，赐福能维持半小时。"),s.blessed?"profile":"stargaze",r);
            case MIA -> s.claims>=2 ? new Plan("今天两份报酬都结清啦，明天再接新单。","profile",r)
                    : new Plan("今天已领"+s.claims+"份。"+(s.canClaim?"「"+s.pending+"」能结账了，点委托板领取。":
                    "先做「"+s.pending+"」，"+s.duty+"。"),"commissions",r);
            case BARTON -> new Plan("你有"+s.coins+"灯币，擂台加成是"+s.bonus+"。"+(s.coins<40?
                    "先打守卫攒钱，旧装备可以免费换回来。":"先看四十灯币的入门装，同一件只收一次钱。"),"forge",r);
            case ALLEN -> new Plan("擂台积分"+s.elo+"。"+(s.training<2
                    ?"进场自动配发专属武装，先试三次命中；左键连击、F 键翻滚，重剑可右键举剑弹反，也能先找木桩试招。"
                    :"注意脚下光圈，左键连击、F 键 8 向翻滚，重剑可右键举剑弹反。"),"arena",r);
        };
    }

    private static String story(SkyRole role,boolean night) {
        return switch(role) {
            case LINXI -> night?"从这里看，城里的灯像天上掉下来的星星。":"风大时，我就听桥板的声音。老朋友的脚步，一听便知。";
            case SULI -> night?"最后一炉松饼总给守桥的林汐留着。":"纱织说红茶里有云的味道。其实我偷偷加了半勺蜂蜜。";
            case VERA -> night?"今晚去观瀑亭吧。星星的倒影比星图更好认。":"这本旧星图上有块茶渍，苏璃坚称那是一颗新星。";
            case MIA -> night?"最晚交单的那个人，总记得给我带块松饼。":"我把最短的委托贴在下面。小个子的冒险家也该先挑。";
            case BARTON -> night?"收炉后我喜欢听瀑布声。跟淬火时一模一样。":"有回艾伦把盾送来修，盾背上竟刻着一份松饼方子。";
            case ALLEN -> night?"收场后，我会把今天最精彩的一招再练十遍。":"巴顿问我盾背上写着什么。你可别告诉苏璃。";
        };
    }

    static Plan decide(SkyRole r,Intent topic,Scene s,boolean familiar,String previous) {
        if(topic==Intent.WHO) return new Plan(r.identity,r.service,r);
        if(topic==Intent.STORY) return new Plan(story(r,s.night),r.service,r);
        if(topic==Intent.THANKS) return new Plan(s.night?"晚安，回去记得沿着灯走。":"一路顺风。下次来，说声继续就好。",r.service,r);
        if(topic==Intent.CARE) return new Plan(switch(r) {
            case LINXI -> "坐在桥边歇一会儿吧。我陪你看云。";
            case SULI -> "空椅子一直给你留着呢。不点茶也能坐。";
            case VERA -> "把书合上，听一会儿水声吧。今天读到这里就好。";
            case MIA -> "今天不接单也行。明天我还在这里。";
            case BARTON -> "炉火也得歇一歇。等你有精神了再来。";
            case ALLEN -> "输了也能再来。下一场，先试试躲开第一个圈。";
        },r.service,r);
        if(topic==Intent.TRAVEL) return new Plan("离岛用 /sky back 回原地，落点被挡就用 /spawn。岛内走星光罗盘。","warp",LINXI);
        if(topic==Intent.MONEY) return new Plan("账上有"+s.coins+"灯币、"+s.badges+"星徽。"+
                (s.claims<2?"公会今天还能领"+(2-s.claims)+"单。":"单子领完了，可挑战还没首胜的守卫。"),
                s.claims<2?"commissions":"arena",s.claims<2?MIA:ALLEN);
        if(topic==Intent.STARS) return new Plan((s.blessed?"已点亮一项，切换会覆盖。":"先去观瀑亭。")+"锋芒加擂台伤害，溪风增加分享羁绊。","stargaze",VERA);
        if(topic==Intent.PROFILE) return new Plan("纱织羁绊"+s.bond+"级，擂台积分"+s.elo+"。查看档案还能找到职业进度。","profile",VERA);
        if(topic==Intent.OTHER) return new Plan("这件事我还拿不准。"+r.identity,r.service,r);
        SkyRole target=switch(topic) {
            case COURT -> ALLEN;
            case FORGE -> BARTON;
            case GUILD -> MIA;
            case TEA -> SULI;
            case NEXT -> s.canClaim && s.claims<2?MIA:s.training<2?ALLEN:
                    !s.blessed?VERA:!s.full && s.feeds==0 && s.coins>=5?SULI:s.claims<2?MIA:BARTON;
            default -> r;
        };
        Plan offer=job(target,s);
        String lead=target!=r?"这事找"+target.name+"。":topic==Intent.GREET?
                (familiar?"又见面了。":r.greeting):topic==Intent.AGAIN && !previous.isBlank()?"记得，上回说到"+previous+"。":"";
        return new Plan(lead+offer.words,offer.task,target);
    }
}
