package org.afuhome.agentfriend;

import java.util.*;
import java.util.concurrent.atomic.AtomicBoolean;

/** Shared presentation for vanilla inventories and Bedrock forms; no gameplay writes. */
final class AdventureMenuModel {
    static final int SIZE=36;
    static final int[] CONTENT={10,11,12,13,14,15,16,19,20,21,22,23,24,25};
    // The optional Controls mod draws these positions around a wheel and sends ordinary menu clicks.
    static final int[] WHEEL_CELLS={10,11,12,13,14,15,16,19};
    enum Page { HOME,TRAVEL,TRAVEL_CONFIRM,GROWTH,BOOK,ADVENTURE,STORAGE,TRADE,SOCIAL,MEMORIES,COMMON,COMMON_DETAIL,WHEEL,WHEEL_EDIT,WHEEL_PICK,CHARACTER,TIDY_BAG,TIDY_STASH,PARTY,PARTY_CONFIRM,HELP,ONBOARDING,GUIDE_COMPANION,GUIDE_CLASS,GUIDE_SKILLS,ERROR }
    enum Action {
        NONE,CLOSE,BACK,HOME,TRAVEL,GROWTH,ADVENTURE,STORAGE,TRADE,SOCIAL,MEMORIES,COMMON,CHARACTER,HELP,
        BOOK_READ,CLASS_MENU,SKILL_MENU,SPELLBOOK_MENU,TALENT_MENU,QUEST_MENU,COMMON_DETAIL,COMMON_PAGE,COMMON_USE,COMMON_EQUIP,WHEEL,WHEEL_PAGE,WHEEL_CAST,WHEEL_EDIT,WHEEL_SLOT,WHEEL_PICK_PAGE,WHEEL_ASSIGN,WHEEL_CLEAR,WHEEL_DEFAULTS,
        TRAINING_MENU,CONQUEST_MENU,DUNGEON_MENU,GUILD_MENU,CONTRACT_MENU,PLACES_MENU,TRAVEL_APPLY,
        BACKPACK,STASH,TIDY_BAG,TIDY_STASH,TIDY_BAG_CONFIRM,TIDY_STASH_CONFIRM,
        SHOP_MENU,RECYCLE_MENU,AUCTION_MENU,PARTY,PARTY_CONFIRM,PARTY_APPLY,PARTY_MENU,PLAYERS_MENU,WAYPOINTS_MENU,
        PHOTO_MENU,ARCHIVE_MENU,SKIN_MENU,LEGACY_SHORTCUTS,ONBOARDING,ONBOARDING_NEXT,ONBOARDING_DETAILS,CHAT_RULES,
        STORY_MENU,STORY_CHAPTER,STORY_STEP_ACTION,EXPRESS_VILLAGE,CLAIM_STARTER_KIT,SUMMON_COMPANION,
        GUIDE_COMPANION,GUIDE_CLASS,GUIDE_SKILLS,GUIDE_CLASS_DETAIL,GUIDE_SKILL_DETAIL,GUIDE_ACTION
    }
    record Button(int slot,Action action,String payload,String icon,String title,List<String> lore) {
        Button {
            Objects.requireNonNull(action);Objects.requireNonNull(payload);Objects.requireNonNull(title);
            if(slot<0||slot>=SIZE||!icon.matches("[A-Z_]+")||payload.length()>64)throw new IllegalArgumentException("invalid_menu_button");
            lore=List.copyOf(lore);
        }
    }
    record View(Page page,String detail,String title,String content,List<Button> buttons) {
        View {
            Objects.requireNonNull(page);buttons=List.copyOf(buttons);
            if(buttons.stream().map(Button::slot).distinct().count()!=buttons.size())throw new IllegalArgumentException("duplicate_menu_slot");
        }
        Button at(int slot){return buttons.stream().filter(b->b.slot==slot).findFirst().orElse(null);}
        List<Button> actions(){return buttons.stream().filter(b->b.action!=Action.NONE).toList();}
    }
    static Button button(int slot,Action action,String icon,String title,String... lore){return new Button(slot,action,"",icon,title,List.of(lore));}
    static Page destination(Action action){return switch(action){
        case HOME->Page.HOME;case TRAVEL->Page.TRAVEL;case GROWTH->Page.GROWTH;case ADVENTURE->Page.ADVENTURE;case STORAGE->Page.STORAGE;
        case TRADE->Page.TRADE;case SOCIAL->Page.SOCIAL;case MEMORIES->Page.MEMORIES;case COMMON->Page.COMMON;
        case WHEEL->Page.WHEEL;case WHEEL_EDIT->Page.WHEEL_EDIT;case CHARACTER->Page.CHARACTER;case TIDY_BAG->Page.TIDY_BAG;case TIDY_STASH->Page.TIDY_STASH;case PARTY->Page.PARTY;case HELP->Page.HELP;
        case ONBOARDING->Page.ONBOARDING;
        case GUIDE_COMPANION->Page.GUIDE_COMPANION;case GUIDE_CLASS->Page.GUIDE_CLASS;case GUIDE_SKILLS->Page.GUIDE_SKILLS;
        default->null;
    };}
    static Page parent(Page page){return switch(page){
        case COMMON,CHARACTER,WHEEL->Page.GROWTH;case WHEEL_EDIT->Page.WHEEL;case WHEEL_PICK->Page.WHEEL_EDIT;case COMMON_DETAIL->Page.COMMON;case TIDY_BAG,TIDY_STASH->Page.STORAGE;case PARTY_CONFIRM->Page.PARTY;case PARTY,HELP->Page.SOCIAL;case GUIDE_CLASS,GUIDE_SKILLS->Page.GUIDE_COMPANION;default->Page.HOME;
    };}
    /** Revalidate an explicit choice against the current native invitation, never a cached roster. */
    static String partyAction(String token,boolean available,boolean inParty,String inviter){
        if(!available||inParty)return null;
        if(token.equals("create"))return inviter==null?"create":null;
        String[] parts=token.split("\\|",-1);
        return parts.length==2&&Set.of("accept","decline").contains(parts[0])&&parts[1].matches("[0-9a-f-]{36}")&&parts[1].equals(inviter)?parts[0]:null;
    }
    static List<Button> category(Page page){return switch(page){
        case HOME->List.of(
            button(10,Action.GROWTH,"EXPERIENCE_BOTTLE","角色与技能","选择六大职业、学习技能与天赋"),
            button(13,Action.ADVENTURE,"FILLED_MAP","主线与冒险","六章主线、公会悬赏、练习塔与艾恩葛朗特"),
            button(16,Action.STORAGE,"CHEST","背包与仓库","随身大背包与十页个人仓库"),
            button(19,Action.TRADE,"GOLD_INGOT","商城与交易","购买补给、装备回收与玩家交易行"),
            button(22,Action.SOCIAL,"PLAYER_HEAD","队伍与伙伴","组队、寻找队友与个人传送点"),
            button(25,Action.MEMORIES,"PAINTING","留影与日记","女神相机留影、日记档案与外观"));
        case TRAVEL->List.of(
            button(10,Action.PLACES_MENU,"COMPASS","公共地点传送","村庄、试炼塔入口与已开放的地标","成功传送才消耗魔力"),
            button(13,Action.WAYPOINTS_MENU,"LODESTONE","我的传送点","保存当前地点，选择已保存地点快速移动","先查看目的地和消耗"),
            button(16,Action.PLAYERS_MENU,"PLAYER_HEAD","找队友 · 战斗增援","选队友，再点传送；支持跨世界和战斗增援","进入副本会检查装备并自动登记参战"),
            new Button(22,Action.COMMON_DETAIL,"home","ENDER_PEARL","归乡术",List.of("查看归乡目的地、魔力和冷却，再点击施放")));
        case GROWTH->List.of(
            button(10,Action.CHARACTER,"PLAYER_HEAD","我的角色","查看实际等级、经验、生命与魔力"),
            button(12,Action.CLASS_MENU,"IRON_CHESTPLATE","选择职业","先查看职业，再自行确认选择","浏览不会替你选职"),
            button(14,Action.SKILL_MENU,"ENCHANTED_BOOK","职业技能","查看、学习与装备职业技能","学习的点数和条件以详情为准"),
            button(16,Action.TALENT_MENU,"NETHER_STAR","天赋树","打开自己的天赋界面","先看条件，再确认分配"),
            button(20,Action.COMMON,"BLAZE_ROD","通用生存技能","归乡、治疗、闪现、跃空及留影特效","先看说明，再点击使用"),
            button(24,Action.LEGACY_SHORTCUTS,"COMPASS","常用快捷栏","常用地点与玩法入口"));
        case BOOK->List.of(
            button(10,Action.CHARACTER,"PLAYER_HEAD","查看角色状态","职业、经验、学习点、生命与魔力"),
            button(12,Action.SKILL_MENU,"ENCHANTED_BOOK","查看与学习职业技能","等级、学习点和职业要求以技能书为准"),
            button(14,Action.COMMON,"BLAZE_ROD","浏览通用技能","可查看效果并选一个轮盘槽位"),
            button(16,Action.WHEEL_EDIT,"REPEATER","选择快捷技能","选槽位，再选通用技能或已学职业技能"),
            button(19,Action.CLASS_MENU,"IRON_CHESTPLATE","选择职业","先查看各职业，确认后才会选职"),
            button(20,Action.WHEEL,"END_CRYSTAL","打开施法轮盘","需要瞄准时，先在游戏中瞄准再潜行使用罗盘"),
            staffSpellButton(),
            button(24,Action.BOOK_READ,"WRITTEN_BOOK","翻阅命格书","查看原有旅途、成长和副本说明"));
        case ADVENTURE->List.of(
            button(10,Action.STORY_MENU,"WRITTEN_BOOK","主线战役与支线","查看六章主线进度、NPC对话与居民支线"),
            button(12,Action.CONTRACT_MENU,"LECTERN","公会悬赏委托","战斗、探索、制造与远征委托"),
            button(14,Action.DUNGEON_MENU,"MAP","遗迹地下城","团队秘宝挑战、黑旗营地与亡灵墓穴"),
            button(16,Action.TRAINING_MENU,"WOODEN_SWORD","村庄练习塔","熟悉连招与团队救援的实战演练场"),
            button(20,Action.CONQUEST_MENU,"IRON_SWORD","艾恩葛朗特攻略","正式浮空城第一层挑战与首领战"),
            button(24,Action.GUILD_MENU,"GOLD_NUGGET","冒险者公会与任务","查看冒险者声望段位与公会看板"));
        case STORAGE->List.of(
            button(10,Action.BACKPACK,"BARREL","随身大背包","打开本人54格大背包","与远程个人箱分别存放"),
            button(12,Action.STASH,"ENDER_CHEST","个人仓库 · 10页540格","打开十个页码按钮，选择任意一页","任务奖励和购买商品也在这里"),
            button(14,Action.TIDY_BAG,"CHEST","合并背包堆叠","整理前会再次确认","只合并同组件物品，不丢弃、不出售"),
            button(16,Action.TIDY_STASH,"HOPPER","整理个人箱","合并全部10页的堆叠，装备排在前面","保留物品，整理后请重新查看槽位"),
            button(22,Action.RECYCLE_MENU,"GOLD_INGOT","回收多余装备","先查看报价和保留范围","不会因为打开页面就卖掉物品"));
        case TRADE->List.of(
            button(10,Action.SHOP_MENU,"GOLD_INGOT","金币商城","查看价格，购买装备和物资","商品送入个人箱"),
            button(13,Action.RECYCLE_MENU,"ANVIL","装备回收","多余装备可换金币","先预览报价，再确认"),
            button(16,Action.AUCTION_MENU,"CHEST","玩家交易行","查看其他玩家出售的商品","上架和购买使用现有交易确认"),
            button(22,Action.STASH,"ENDER_CHEST","领取购买商品","打开个人箱页码选择"));
        case SOCIAL->List.of(
            button(10,Action.PARTY,"CAMPFIRE","组队大厅","创建队伍、查看邀请或管理队伍","打开菜单不代表已经入队"),
            button(13,Action.PLAYERS_MENU,"PLAYER_HEAD","找队友与支援","查看世界与位置，追踪或传送","跨世界不能只比较XYZ"),
            button(16,Action.WAYPOINTS_MENU,"LODESTONE","我的传送点","保存、查看和管理个人地点","点击目的地前会显示传送消耗"),
            button(22,Action.HELP,"OAK_SIGN","聊天与入门说明","查看服务器当前聊天范围和用法","附近聊天与全服喊话分别发送"));
        case MEMORIES->List.of(
            button(10,Action.PHOTO_MENU,"SPYGLASS","女神相机","选择视角、描述和拍摄方式","照片按本人选择公开或保留私有"),
            button(13,Action.ARCHIVE_MENU,"BOOKSHELF","日记与档案","阅读大家公开的日记和旅行记录"),
            button(16,Action.SKIN_MENU,"PLAYER_HEAD","皮肤与模型","进入现有外观选择入口"),
            button(22,Action.PLACES_MENU,"COMPASS","旅行地点","公共地标、私人地点与探索入口"));
        default->List.of();
    };}
    static Button staffSpellButton(){
        return button(22,Action.SPELLBOOK_MENU,"BOOK","选择法杖右键法术","打开原生法术书，选择已学法术",
                "学徒法杖：攻击键放基础飞弹，使用键放准备好的法术");
    }
    static Button onboardingNext(String step) {
        return switch (step) {
            case "register" -> new Button(22, Action.ONBOARDING_NEXT, step, "NAME_TAG", "登记为冒险者",
                    List.of("免费登记，之后可自选委托。"));
            case "guide_start" -> new Button(22, Action.ONBOARDING_NEXT, step, "WRITABLE_BOOK", "报名新手实习",
                    List.of("练习看技能、施法和交付委托。"));
            case "catalog" -> button(22, Action.COMMON, "BOOK", "打开技能图鉴", "查看效果、魔力和操作方式。");
            case "cast" -> new Button(22, Action.COMMON_DETAIL, "fireworks", "FIREWORK_ROCKET", "练习烟花术",
                    List.of("先看技能说明，再按「使用一次」。"));
            case "route_choose", "life_accept" -> new Button(22, Action.ONBOARDING_NEXT, step, "FILLED_MAP", "挑选第一张委托",
                    List.of("可选探索、讨伐、制作或其他路线。"));
            case "guild_progress" -> button(22, Action.CONTRACT_MENU, "LECTERN", "查看在途公会委托",
                    "核对当前目标，达标后在原委托页交付。");
            case "life_progress", "life_claim" -> new Button(22, Action.ONBOARDING_NEXT, step, "EMERALD", "查看在途生活委托",
                    List.of("查看自己的委托进度和交付入口。"));
            case "complete" -> button(22, Action.ADVENTURE, "FILLED_MAP", "挑选下一次冒险",
                    "从委托、村庄练习塔或遗迹继续。");
            default -> null;
        };
    }
    /** Bound CJK tooltips by display columns, rather than cutting a surrogate pair. */
    static List<String> lines(String text,int columns,int maximum){
        if(columns<4||maximum<1)throw new IllegalArgumentException("invalid_text_budget");
        text=text.replaceAll("§[0-9a-fk-orA-FK-OR]","").replaceAll("[\\p{Cntrl}\\s]+"," ").strip();
        var out=new ArrayList<String>();var line=new StringBuilder();int width=0;
        for(int cp:text.codePoints().toArray()){
            int n=cp>=0x2e80?2:Character.getType(cp)==Character.NON_SPACING_MARK?0:1;
            if(width+n>columns){out.add(line.toString());line.setLength(0);width=0;if(out.size()==maximum){String last=out.removeLast();out.add(last+"…");return List.copyOf(out);}}
            line.appendCodePoint(cp);width+=n;
        }
        if(!line.isEmpty()||out.isEmpty())out.add(line.toString());return List.copyOf(out);
    }
    /** Actor-bound, single-use capability. Invalid or foreign responses cannot consume it. */
    static final class Ticket {
        final UUID owner,id=UUID.randomUUID();final long expires;private final AtomicBoolean consumed=new AtomicBoolean();
        Ticket(UUID owner,long now){this.owner=Objects.requireNonNull(owner);expires=Math.addExact(now,120_000);}
        boolean consume(UUID actor,int index,int size,long now){return owner.equals(actor)&&now<=expires&&index>=0&&index<size&&consumed.compareAndSet(false,true);}
        void close(){consumed.set(true);}
    }
}
