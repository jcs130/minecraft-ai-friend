package city.qideng.voice;

import java.util.List;

public final class VoiceAddressTest {
    private static final List<String> CAST=List.of("苏璃","木槿","小禾","小禾苗");

    private static void check(String words,String expected,String question) {
        var parsed=VoiceAddress.parse(words,CAST);
        if(parsed.stop() || !parsed.name().equals(expected) || !parsed.question().equals(question))
            throw new AssertionError(parsed);
    }

    public static void main(String[] args) {
        check(" 你好，木 槿，请问船几点开？","木槿","请问船几点开？");
        check("小禾苗","小禾苗","你好");
        check("苏黎你好我喜欢蓝色","苏璃","你好我喜欢蓝色");
        check("苏里你好我喜欢蓝色","苏璃","你好我喜欢蓝色");
        check("木剑你好我喜欢蓝色","木槿","你好我喜欢蓝色");
        check("木剑怎么做","","木剑怎么做");
        check("你好宿里请你说说茶馆的故事","苏璃","请你说说茶馆的故事");
        check("你见过木槿吗？","","你见过木槿吗？");
        check("我想知道怎样结束私聊","","我想知道怎样结束私聊");
        check("木槿，苏璃在哪","木槿","苏璃在哪");
        if(!VoiceAddress.parse("苏黎你好",List.of("苏黎","苏璃")).name().equals("苏黎"))
            throw new AssertionError("exact names take priority");
        if(!VoiceAddress.parse("宿里你好",List.of("木槿")).name().isEmpty())
            throw new AssertionError("no synthetic speaker");
        var stop=VoiceAddress.parse("结束私聊。",CAST);
        var off=VoiceAddress.parse("关闭居民语音！",CAST);
        if(!stop.stop() || stop.off() || !off.stop() || !off.off()) throw new AssertionError("controls");
        System.out.println("PASS direct address, greeting, Mandarin ASR spellings, collision and stop");
    }
}
