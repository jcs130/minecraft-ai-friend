package local.tlmcompat.hybrid;

/** Addressing is deterministic; ordinary conversation never wakes a model. */
final class MaidAddressing {
    private MaidAddressing(){}
    /** Owner-only vocatives in delivered nearby speech, not arbitrary name mentions. */
    static String partnerAddressed(String name,String text){
        String direct=addressed(name,text);
        if(direct!=null)return direct;
        if(name==null||name.isBlank()||text==null)return null;
        String value=text.strip();
        if(value.isEmpty()||value.length()>140||value.startsWith("/")||value.startsWith("!")
            ||value.codePoints().anyMatch(c->Character.isISOControl(c)||c==0xA7)
            ||value.matches(".*[\"“”「」『』].*"))return null;
        int at=value.indexOf(name);
        if(at<0)return null;
        String before=value.substring(0,at).strip();
        String after=value.substring(at+name.length());
        // Accept direct second-person address, or a short conversational vocative.
        // '我和肥鱼聊天' / '肥鱼池' remain third-person mentions, not calls.
        if(before.isEmpty()&&(after.startsWith("你")||after.startsWith("咱")))return value;
        if(!(before.isEmpty()||before.matches("(?:.*[，,。！!？?：:、\\s])?(?:拜托(?:啦|了)?|谢谢(?:你)?|辛苦(?:啦|了)?|走吧|走啦|跟上|等等|对了|好啦|好呀|嘿|喂|嗨)")))return null;
        if(after.isEmpty()||"，,:：!！?？、～~".indexOf(after.codePointAt(0))<0)return null;
        return value;
    }
    /** An explicit name belongs to one guide. A list of names belongs to the group chat route. */
    static String singleGuideAddress(String name, String text) {
        String answer = addressed(name, text);
        if (answer == null) return null;
        String line = text.strip();
        if (line.startsWith("@")) line = line.substring(1);
        return line.substring(name.length()).stripLeading().startsWith("、") ? null : answer;
    }

    /** A short guide question can be resolved without raycast when the player is alone with their guide. */
    static boolean isolatedGuideQuestion(String text) {
        if (text == null || text.isBlank() || text.length() > 40) return false;
        String line = text.strip().replaceFirst("[？?。！!]+$", "");
        return line.matches("(?:我)?(?:现在)?(?:该|应该|要)?(?:干什么|做什么|干嘛|往哪(?:里)?走|去哪(?:里)?)")
            || line.matches("(?:附近|周围)(?:有)?(?:什么|哪些)(?:怪(?:物)?|敌人)")
            || line.matches("(?:练习塔|试炼塔|互助仓|补给箱|冒险者公会)(?:在哪(?:儿|里)?|怎么走)")
            || line.equals("天黑了吗");
    }

    static String addressed(String name,String text){
        if(name==null||name.isBlank()||text==null)return null;
        String value=text.strip();
        if(value.startsWith("@"))value=value.substring(1);
        if(!value.startsWith(name))return null;
        value=value.substring(name.length());
        if(value.isEmpty())return null;
        int first=value.codePointAt(0);
        if(!(Character.isWhitespace(first)||"，,:：!！?？、".indexOf(first)>=0))return null;
        value=value.stripLeading().replaceFirst("^[，,:：!！?？、]+\\s*", "").strip();
        return value.isEmpty()||value.length()>140||value.codePoints().anyMatch(c->Character.isISOControl(c)||c==0xA7)?null:value;
    }
}
