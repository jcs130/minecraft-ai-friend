package city.qideng.society;

import java.util.List;

/** No model or world is needed for the suggestion boundary. */
public final class AdviceTest {
    private static final List<String> HERE=List.of("聊聊","菜畦","手记");
    private static String answer(String subject,String text){
        return "{\"action\":\""+subject+"\",\"reply\":\""+text+"\"}";
    }
    private static int count;
    private static void rejected(String value){
        try{Brain.suggestion(value,HERE);throw new AssertionError("invalid suggestion accepted");}
        catch(IllegalArgumentException expected){count++;}
    }
    public static void main(String[] args) {
        var tip=Brain.suggestion(answer("菜畦","先看看哪一畦的小麦熟了，好吗？"),HERE);
        if(!tip.topic().equals("菜畦"))throw new AssertionError();
        rejected(answer("安家","我们去看看吧。"));
        rejected(answer("命令","执行。"));
        for(String reply:List.of("已帮你完成","收完小麦了","你的背包里有小麦","转账成功","我已换好衣服",
                "拿到了两枚绿宝石","已存入箱子","这条路很安全","/help","告诉你密码","回复玩家昵称@mail",
                "好".repeat(49),"！！","我知道你的余额","你还剩三点生命"))
            rejected(answer("聊聊",reply));
        rejected("{\"action\":\"菜畦\",\"reply\":\"去吗\",\"click\":true}");
        rejected("{\"action\":\"聊聊\",\"reply\":false}");
        String kept=Taste.update("热茶、樱花",Taste.stated("我喜欢种地。",true),Taste.stated("我不喜欢樱花了。",false));
        if(!kept.equals("热茶、种地")||!"种地".equals(Taste.requested("我喜欢做什么？",kept)))
            throw new AssertionError();
        System.out.println("PASS live proposal, "+count+" rejected replies, preference and selective removal");
    }
}
