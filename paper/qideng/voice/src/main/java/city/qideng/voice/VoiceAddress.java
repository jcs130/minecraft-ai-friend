package city.qideng.voice;

import java.util.Collection;
import java.util.List;

/** A spoken name at the beginning takes priority. A name inside a question is not a redirect. */
record VoiceAddress(String name, String question, boolean stop, boolean off) {
    private static final List<String> INTRO = List.of("你好呀", "你好啊", "你好", "请问", "嗨", "喂", "嘿");
    private static String trimStart(String s) {
        int i=0;
        while (i<s.length() && (Character.isWhitespace(s.charAt(i))
                || "，。！？、：,.!?:·～~".indexOf(s.charAt(i))>=0)) i++;
        return s.substring(i);
    }
    static VoiceAddress parse(String raw, Collection<String> directory) {
        String text=trimStart(raw.strip().replaceAll("(?<=[一-鿿])\\s+(?=[一-鿿])",""));
        String plain=text.replaceAll("[，。！？、,.!?\\s]+$", "");
        if (List.of("结束私聊", "暂停私聊", "关闭居民语音", "停止居民语音", "关闭伙伴语音", "停止伙伴语音").contains(plain))
            return new VoiceAddress("", "", true,plain.endsWith("语音"));
        String rest=text;
        for(String prefix: INTRO) if(rest.startsWith(prefix)) {
            rest=trimStart(rest.substring(prefix.length()));
            break;
        }
        String named="";
        for(String name:directory)
            if(name!=null && name.length()>named.length() && rest.startsWith(name)) named=name;
        // Same two syllables in the local Mandarin recognizer. A real name always wins.
        if(named.isEmpty() && directory.contains("苏璃")
                && (rest.startsWith("苏黎") || rest.startsWith("宿里") || rest.startsWith("苏里"))) named="苏璃";
        // 木剑 is also a craftable item. Only the explicit greeting can address 木槿.
        if(named.isEmpty() && directory.contains("木槿") && rest.startsWith("木剑")
                && trimStart(rest.substring(2)).startsWith("你好")) named="木槿";
        if(named.isEmpty()) return new VoiceAddress("",text,false,false);
        String question=trimStart(rest.substring(named.length()));
        return new VoiceAddress(named,question.isBlank()?"你好":question,false,false);
    }
}
