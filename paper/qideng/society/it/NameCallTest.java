package city.qideng.society;

/** Pure checks for the vocative grammar. Does not load Paper. */
public final class NameCallTest {
    public static void main(String[] args) {
        for(String call:new String[]{"木槿","木槿！","嗨，木槿","木槿你好","木槿.你好","＠木槿 你好","@木槿，你好"})
            check(call,"你好");
        check("请问木槿，今天去哪儿？","今天去哪儿？");
        for(String call:new String[]{"木槿我喜欢蓝色","木槿，我喜欢蓝色","早安，木槿！我喜欢蓝色"})
            check(call,"我喜欢蓝色");
        for(String ordinary:new String[]{"木槿的茶铺","我去找木槿"," @QdOther 木槿，你好","!木槿你好",
                "！木槿你好","/msg 木槿，早","有人见过木槿吗","木槿花开了吗","木槿给了我几枚灯币","木槿说过她认识白绒"})
            check(ordinary,null);
        System.out.println("PASS direct names, greetings, ordinary mentions, private and public channels");
    }

    private static void check(String line,String expected) {
        if(!java.util.Objects.equals(expected,NameCall.directed(line,"木槿")))
            throw new AssertionError(line);
    }
}
