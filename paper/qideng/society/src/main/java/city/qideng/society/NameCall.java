package city.qideng.society;

import java.util.regex.Pattern;

/** A vocative at the beginning is distinct from a name mentioned in a sentence. */
final class NameCall {
    private static final Pattern GREETING=Pattern.compile(
        "^(?:你好|您好|请问|嗨|哈喽|嘿|早上好|早安|中午好|下午好|晚上好|晚安|喂)[呀啊]?[\\s，,。！？!?、：:～~]*");
    private static final Pattern SEPARATOR=Pattern.compile("^[\\s，,。.:·！？!?、：～~]+");
    private static final Pattern ADDRESS=Pattern.compile(
        "^(?:你|您|早|晚|午安|嗨|哈喽|下雨|走|看|能|可|今|我|帮|来|去|在|请|有|干|还|附近|怎么|饿|先|好|一起|忙|给(?!了)|说(?!过|了)|想|带|最近|吃|喝|听|知道|记得|认得|要不要|愿意|哪里|为什么|什么|讲|借|告诉|教|卖|再见|谢谢|多谢|刚才|刚刚|问|呀|啊|哎)");
    private NameCall() {}

    /** Returns null for ordinary conversation. Bare calls are a greeting. */
    static String directed(String line,String name) {
        if(line==null || name==null || name.isEmpty() || !line.contains(name)) return null;
        String s=line.strip();
        if(!s.startsWith(name)) s=GREETING.matcher(s).replaceFirst("");
        if(s.startsWith("@") || s.startsWith("＠")) s=s.substring(1).stripLeading();
        if(!s.startsWith(name)) return null;
        String tail=s.substring(name.length());
        if(!tail.isEmpty() && !SEPARATOR.matcher(tail).find() && !ADDRESS.matcher(tail).find()) return null;
        String words=SEPARATOR.matcher(tail).replaceFirst("").strip();
        return words.isEmpty()?"你好":words;
    }
}
