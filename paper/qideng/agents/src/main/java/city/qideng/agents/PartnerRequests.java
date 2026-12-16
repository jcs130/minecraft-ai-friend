package city.qideng.agents;

import java.sql.SQLException;
import java.util.*;
import org.bukkit.Material;
import static city.qideng.agents.Partners.Seat;
import static city.qideng.agents.PartnerPolicy.*;

/** The same small vocabulary for actual speech and nearby chat. No text-to-command conversion. */
final class PartnerRequests {
    enum Request { STOP, WAIT, GO, FIELD, BAG, BIN, CRAFT, BREAD, STYLE, VOICE, SKILL, JOURNAL, NOTE, NONE }
    private final Partners team;
    PartnerRequests(Partners team){this.team=team;}

    static Request parse(String line){
        String s=normal(line).replaceAll("[\\s，,。？?！!、：:]+","");
        if(s.matches(".*(先别干了|别忙了|先停一下|先停下|停工|停止工作|停止农活|收工吧|不要再收了|不用做了|取消任务)$"))return Request.STOP;
        if(s.matches(".*我(?:现在|平时|已经|最|以前)?(?:不再|不)?(?:喜欢|偏爱|爱吃|爱喝|爱).*"))return Request.NONE;
        if(s.matches(".*(不要|别去|别再|不想|不许|不用|不必|不准|不跟|别动|别拿|别碰|别收|有没有|会不会|不是|是不是|假如|如果|能不能不|为什么).*"))return Request.NONE;
        if(s.matches(".*(跟我走|跟上来|跟着我|跟过来|随我走|走吧|过来吧|继续跟随)(呀|吧|啊|啦)?$"))return Request.GO;
        if(s.matches(".*(等我一下|这里等|这儿等|在这等|原地等|在原地待|留在这里|等等我)(一下|一会|着|我|我吧|吧|呀)?$"))return Request.WAIT;
        if(s.matches(".*(给我|想|做|来|烤|准备|帮忙|弄|需要|要).{0,6}(面包|干粮).*"))return Request.BREAD;
        if(s.matches(".*(收菜|收田|种地|农活|收割|收庄稼|照料菜|收小麦|照看菜|帮我种|照顾菜|收胡萝卜|收土豆|收甜菜).*"))return Request.FIELD;
        if(s.matches(".*(箱子|搬运|入库|家用箱|取料|领料|仓库|放到箱|木桶).*"))return Request.BIN;
        if(s.matches(".*(背包|行囊|包里|拿着什么|带了什么|带着什么|整理物品|看看装备).*"))return Request.BAG;
        if(s.matches(".*(合成|配方|做东西|工坊|做火把|做木板|做些工具|加工|能做点啥).*"))return Request.CRAFT;
        if(s.matches(".*(换声|声音|音色|试听|声线).*"))return Request.VOICE;
        if(s.matches(".*(换装|换衣服|打扮|改名|换外观|换职业|换造型|换个名字).*"))return Request.STYLE;
        if(s.matches(".*(开启守护|停止守护|学习照护|开照护|关闭照护|同意照护|学技能|研习|拜师).*"))return Request.SKILL;
        if(s.matches(".*(手记|收成|同行记录).*"))return Request.JOURNAL;
        if(s.matches(".*(想聊聊|谈谈心|商量一下|聊会天|说说心里话|说悄悄话|聊聊天).*"))return Request.NOTE;
        return Request.NONE;
    }
    void respond(Seat s,String words,java.util.function.Consumer<Runnable> resume) throws SQLException {
        if(words==null||words.isBlank()||words.length()>128||words.chars().anyMatch(Character::isISOControl)
                ||!Partners.eligible(s.owner)||team.generation(s.owner,s.body)<1
                ||!Scene.visible(s.owner,s.body,8)||!s.body.hasLineOfSight(s.owner))return;
        long now=System.currentTimeMillis();
        for(String alias:List.of(s.name(),"伙伴")){
            if(called(words,alias)&&words.length()>=alias.length()){
                words=words.substring(alias.length()).replaceFirst("^[，、。：:,.!?！？\\s]+","");
                break;
            }
        }
        var choice=parse(words);
        if(choice!=Request.STOP&&sayLater(s,now))return;
        if(choice==Request.NONE||choice==Request.NOTE){
            var topic=intent(words);
            if(!words.isBlank()&&(Counsel.personal(words)||topic==Intent.NONE||
                    (topic==Intent.FOOD||topic==Intent.WORK)&&team.models.anecdote(s,words)!=null)&&
                    !words.matches("^(想聊聊|聊聊天|谈谈心|商量一下|说悄悄话|聊会天)[？?！!。吧吗]*$")){
                team.counsel.ask(s,words,false,resume,null);return;
            }
            if(choice==Request.NONE){
                team.answer(s,topic==Intent.NONE?Intent.HELLO:topic);return;
            }
        }
        // Only reversible movement can start immediately. Resource use and new grants are button-only.
        if(choice==Request.STOP){
            team.duty.follow(s);CompanionDuty.still(s.body);
            tell(s,"好，我先停下。");return;
        }
        if(choice==Request.GO||choice==Request.WAIT){
            var mode=choice==Request.GO?CompanionDuty.Mode.FOLLOW:CompanionDuty.Mode.WAIT;
            team.duty.begin(s,mode);
            if(team.generation(s.owner,s.body)>0&&s.task.mode==mode)
                tell(s,choice==Request.GO?"好，我跟你走。":"我在这里等你。");
            return;
        }
        String tab=switch(choice){
            case BREAD->"recipe-bread";case CRAFT->"make";case FIELD->"farm";case BIN->"bins";
            case STYLE->"role";case VOICE->"tones0";case SKILL->"growth";case JOURNAL->"diary";
            case BAG->"travel";case NOTE->"heart";default->"chats";
        };
        String line=switch(choice){
            case BREAD,CRAFT->"我先核对要用的材料。";
            case FIELD->"我先看看田里有什么能收。";
            case BIN->"我们一起确认要用哪个箱子。";
            case BAG->"我在，先给你看看行囊。";
            case VOICE->"我给你挑了几种声音，先听听看。";
            case NOTE->"好呀，你想和我说什么？";
            default->"我把要做的事写在这儿了。";
        };
        if(!tell(s,line))return;
        if(choice==Request.BAG)team.luggage.open(s);
        else team.cards.show(s,tab);
    }
    private static boolean sayLater(Seat s,long now){return now<s.nextQuestion;}
    private boolean tell(Seat s,String line) throws SQLException {
        if(!team.say(s,line,"work",true))return false;
        team.note(s,CompanionBook.Mark.ANSWER);return true;
    }
}
