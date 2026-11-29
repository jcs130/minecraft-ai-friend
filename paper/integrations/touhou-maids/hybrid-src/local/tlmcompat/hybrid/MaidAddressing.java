package local.tlmcompat.hybrid;

import java.text.Normalizer;
import java.util.List;

/** Addressing is deterministic; ordinary conversation never wakes a model. */
final class MaidAddressing {
    private MaidAddressing(){}
    private static final List<String> GUIDE_LEADS=List.of(
        "跟我","跟上","等我","在这等","留在这里","到我这","过来","帮我","保护我",
        "先停一下","停一下","别跟","我们","咱们","你在","你能","你可以");

    /** ASR often removes the pause after a name. Require a clear request if there is no separator. */
    static String guideWake(String name,String text){
        if(name==null||name.isBlank()||text==null||text.length()>140
            ||text.codePoints().anyMatch(c->Character.isISOControl(c)||Character.getType(c)==Character.FORMAT||c==0xA7)
            ||text.matches(".*[\"“”「」『』].*"))return null;
        String value=Normalizer.normalize(text,Normalizer.Form.NFKC).strip();
        String key=Normalizer.normalize(name,Normalizer.Form.NFKC).strip();
        if(value.startsWith("/")||value.startsWith("!"))return null;
        String addressed=addressed(key,value);
        if(addressed!=null)return addressed;
        String start=value.startsWith("@")?value.substring(1):value;
        if(!start.regionMatches(true,0,key,0,key.length()))return partnerAddressed(key,value);
        String remainder=start.substring(key.length()).strip();
        if(remainder.isEmpty()||remainder.matches("[,!?。:、~]+"))return "你在吗？";
        if(remainder.matches("^[,!?。:、~].*"))return remainder.replaceFirst("^[,!?。:、~]+\\s*","");
        return GUIDE_LEADS.stream().anyMatch(remainder::startsWith)?remainder:partnerAddressed(key,value);
    }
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
