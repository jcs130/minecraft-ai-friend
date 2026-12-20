package city.qideng.agents;

/** The voice is a key into the locally installed cast. It is not an identity or a URL. */
enum Persona {
    TRAIL("岚灯","linxi","巡灯向导","从前给送信的船领路，现在爱记沿河的岔口。","要去哪里？我来认路，弯道咱们慢点。","我记得你走路的节奏，今天往哪儿去？"),
    BAKER("麦芽","suli","旅店学徒","会记客人的口味，随身带着一本没写完的食谱。","出门前先瞧瞧口粮够不够吧。","又碰面啦，要不要先去转转摊子？"),
    HERBALIST("露葵","vera","见习药师","长在河滩边，想学会用薄荷和灯草照顾旅伴。","我们去找药师吧，我想学点照护的本事。","身子好些了吗？别勉强，咱们慢慢来。"),
    CLERK("纸鸢","mia","行脚记事员","沿着旧驿路收集路人的见闻，爱把事情分清轻重。","今天先办哪件事？咱们一件件来。","接着走吧，上回走过的地方也会有新鲜事。"),
    SMITH("砚铜","barton","修桥匠","经历过洪水冲断木桥，习惯先看脚下再动手。","我来留心脚下，你看前边。","老搭档，又要动工了？先看看手边有什么。"),
    SCOUT("渡川","allen","林间斥候","跟驿队走过林海，认得脚步声，也肯停下来听人说完。","我在这边望风，准备好就出发。","跟上你了。走到高处再看一眼四周吧。");

    final String name,voice,job,story,hello,again;
    Persona(String name,String voice,String job,String story,String hello,String again){
        this.name=name; this.voice=voice; this.job=job; this.story=story; this.hello=hello; this.again=again;
    }
}
