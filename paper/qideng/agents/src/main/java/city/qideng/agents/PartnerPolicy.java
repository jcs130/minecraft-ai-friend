package city.qideng.agents;

import java.text.Normalizer;
import java.util.*;
import java.util.regex.Pattern;

/** Pure domain decisions. No entity implementation, physical control or voice API. */
final class PartnerPolicy {
    enum Need { FIRE, CRITICAL, DANGER, HUNGER, NIGHT, QUIET }
    enum Intent { HELLO, WORK, CARE, HEALTH, DIRECTION, SAFETY, FOOD, TEACH, MEMORY, NONE }
    record Sight(double health,double maxHealth,int food,boolean burning,boolean night,int armor,
                 int threats,String closest,boolean foodAvailable,boolean healer,boolean allowed,
                 int mana,boolean teacher,int timesCared,int days) {}

    // The old resident library only reuses social words. Never reuse an answer about live facts.
    private static final Pattern ADDRESS=Pattern.compile("^[\\s@，,。！？!?、.:：·]+|[\\s，,。！？!?、.:：·]+$");
    private static final Set<String> RESERVED=Set.of("管理员","服主","客服","系统","伙伴","向导","女仆",
        "全体","世界","就绪","服务器","千灯纪","栖灯云城","林汐","苏璃","薇拉","米娅","巴顿","艾伦");
    static String normal(String s){return Normalizer.normalize(s.strip(),Normalizer.Form.NFKC).toLowerCase(Locale.ROOT);}
    static boolean validName(String n){
        return n!=null&&n.matches("[\\u4e00-\\u9fff]{2,6}")&&RESERVED.stream().noneMatch(n::contains);
    }
    static boolean called(String line,String name){
        String s=normal(line),who=normal(name);
        if(who.isEmpty())return false;
        s=ADDRESS.matcher(s).replaceAll("");
        if(!s.startsWith(who))return false;
        String rest=s.substring(who.length());
        // Do not match the first two letters of a longer account, e.g. Lin and Lina.
        return rest.isEmpty()||rest.matches("^[\\s，,。！？!?、.:：·].*")
            ||rest.matches("^(?:你|早|晚上|下雨|走|看|能|可|今|我|帮|来|去|在|请|有|收|看|等|做|跟|先|停|换|把|给|打|领|入|取|烤|拿|准|干|干嘛|还|附近|怎么|饿|先|好|能不能|一起|忙).{0,128}$");
    }
    static Intent intent(String line) {
        String s=normal(line);
        if(s.matches(".*(忘了|还记得|记得我|多久|几天|几次|认识我).*"))return Intent.MEMORY;
        if(s.matches(".*(学|药师|老师|教我).*"))return Intent.TEACH;
        if(s.matches(".*(治疗|照护|救我|加血|疗伤|回血).*"))return Intent.CARE;
        if(s.matches(".*(生命|身体|血量|受伤|几颗心).*"))return Intent.HEALTH;
        if(s.matches(".*(危险|怪物|敌人|附近|安全吗|安全不|夜里|天黑).*"))return Intent.SAFETY;
        if(s.matches(".*(食物|吃|饿|面包|补给|口粮).*"))return Intent.FOOD;
        if(s.matches(".*(方向|在哪|往哪|怎么走|哪边|去哪|带路|前面).*"))return Intent.DIRECTION;
        if(s.matches(".*(忙|工作|来历|能做|干嘛|你是谁|故事|职业|做什么|干什么|在干|帮忙|有什么用).*"))return Intent.WORK;
        if(s.matches(".*(你好|您好|嗨|哈喽|早上好|下午好|晚上好|hello|hi|在吗|早安).*"))return Intent.HELLO;
        return Intent.NONE;
    }
    static Need most(Sight s){
        if(s.burning())return Need.FIRE;
        if(s.health()<=s.maxHealth()*.32)return Need.CRITICAL;
        if(s.threats()>0)return Need.DANGER;
        if(s.food()<=10)return Need.HUNGER;
        if(s.night()&&s.armor()==0)return Need.NIGHT;
        return Need.QUIET;
    }
    static String warning(Need need,Sight s){
        return switch(need){
            case FIRE -> "你着火了！先离开火源，找水灭火。";
            case CRITICAL -> "你伤得不轻，先到安全的地方歇一歇。";
            case DANGER -> "当心，"+s.closest()+"有动静，先别闷头往前冲。";
            case HUNGER -> s.foodAvailable()?"先吃点东西再走，包里还有食物。":"你饿了，先找个摊子补点口粮吧。";
            case NIGHT -> "天黑了，你还没穿护甲，先沿有灯的路走吧。";
            case QUIET -> "";
        };
    }
    static String line(Persona p,Intent i,Sight s,boolean familiar,String direction) {
        return switch(i) {
            case WORK -> p.story;
            case SAFETY -> s.threats()>0?"我看见了"+s.threats()+"个敌对生物，最近的在"+s.closest()+"。":
                (s.night()?"天黑了，":"眼下天还亮，")+"我暂时没看见附近有怪。";
            case HEALTH -> "我看你还剩"+(int)Math.ceil(s.health())+"点生命，满血是"+(int)Math.ceil(s.maxHealth())+"点。";
            case FOOD -> s.foodAvailable()?"你的背包里还有能吃的，先补口粮吧。":"你身上没看到口粮，咱们找找附近的摊子吧。";
            case DIRECTION -> direction;
            case CARE -> !s.healer()?"我还没学会照护，得先跟药师学。":!s.allowed()?"要是信得过我，请在伙伴手册里同意照护。":
                s.mana()<8?"我现在法力不够。先补给，别硬撑。":"我会在你受重伤、离我够近时照护你。";
            case TEACH -> s.healer()?"我已经学会照护啦。要我照应你，在手册里点同意就好。":
                s.teacher()?"药师就在身旁。点手册里的拜师，我想试试！":"咱们先找位清醒的药师，我得走到他身边才能学。";
            case MEMORY -> "咱们已同行"+s.days()+"天。"+(s.timesCared()>0?"我帮你疗过"+s.timesCared()+"次伤。":"我还记得你给我选的这份差事。");
            case HELLO,NONE -> familiar?p.again:p.hello;
        };
    }
    /** State edges survive ordinary polling. A quiet check is free and a muted warning is not consumed. */
    static final class Reminders {
        private final EnumMap<Need,Long> last=new EnumMap<>(Need.class);
        private Need delivered=Need.QUIET;
        private long nightId=Long.MIN_VALUE;
        private long quietUntil;
        Need choose(Sight s,long now,long night){
            Need n=most(s);
            if(n==Need.QUIET){delivered=n;return n;}
            if(last.containsKey(n)&&now-last.get(n)<(n==Need.FIRE||n==Need.CRITICAL?45_000:120_000))return Need.QUIET;
            if(n==Need.NIGHT&&nightId==night)return Need.QUIET;
            if(n==delivered&&n!=Need.NIGHT)return Need.QUIET;
            if(now<quietUntil&&n!=Need.FIRE&&n!=Need.CRITICAL)return Need.QUIET;
            return n;
        }
        void accepted(Need need,long now,long night){
            last.put(need,now);quietUntil=now+12_000;delivered=need;
            if(need==Need.NIGHT)nightId=night;
        }
        void afterConversation(long now){quietUntil=now+12_000;}
    }
    static String direction(double dx,double dz){
        int index=(int)Math.round(Math.atan2(dx,-dz)/(Math.PI/4));
        return List.of("北","东北","东","东南","南","西南","西","西北").get(Math.floorMod(index,8));
    }
}
