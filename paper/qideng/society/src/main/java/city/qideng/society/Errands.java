package city.qideng.society;

/** Authored next steps per stable role. These are intentions, never rewards or completion claims. */
final class Errands {
    private Errands() {}
    static String goal(Cast.Person person,boolean followUp) {
        return switch(person.key()) {
            case "r01" -> followUp?"去桥头打听会打薄荷结的船娘":"挑出香气最清的一把薄荷";
            case "r02" -> followUp?"请人辨辨票角那一圈淡香":"把旧船票按涨水那天的航次排好";
            case "r03" -> followUp?"去茶园问问值夜簿上缺的七页":"描下那枚浅得快看不见的指印";
            case "r04" -> followUp?"给哥哥的茶包添一行小字":"趁露水干前看看庭后的白花茶";
            case "r05" -> followUp?"把退潮时能走的小路标上蓝线":"沿雾里的山脊重画一遍地图";
            case "r06" -> followUp?"试着再染出那一缸云影蓝":"把几束蓝线拿到日光下比一比";
            case "r07" -> followUp?"请街坊听听第九块桥板的响声":"用师傅的半截木尺量一遍桥栏";
            case "r08" -> followUp?"问邮差哪双鞋走湿桥不打滑":"照着门口的鞋楦剪一双鞋底";
            case "r09" -> followUp?"托人打听师姐做的那枚铜扣":"把灯罩对着晨光找一找裂纹";
            case "r10" -> followUp?"请街坊来猜面包上画的是谁":"试着给第一炉餐包压上麦穗纹";
            case "r11" -> followUp?"问问旧邻居是否还记得渔网的结法":"把绳尾上的旧名字念一遍";
            case "r12" -> followUp?"给酒馆的故事另想一个结尾":"到旧酒馆门口听一听风声";
            case "s00" -> followUp?"请街坊看看米粒排的旧河道":"把新米摊在竹席上挑一挑";
            case "s01" -> followUp?"把船上见过的水字收进小册子":"誊出残页上剩下的半个潮字";
            case "s02" -> followUp?"去浮屋旁核对新画的水洼":"给河道图留一块盖章的空白";
            case "s03" -> followUp?"问街坊这回鱼汤里添点什么":"挑几张能包鱼的干荷叶";
            case "s04" -> followUp?"请人去浮屋看花盆里的小青蛙":"记下露华兰长出新叶的日子";
            case "s10" -> followUp?"把神社檐角的浅葱色织进窗帘":"挑一块薄布试窗边的光";
            case "s11" -> followUp?"和邻居比比三种竹窗花格":"从料筐里找几段合适的竹片";
            case "s12" -> followUp?"问归船还能不能望见岸边的水草":"到岸边数一数回航的船";
            case "s13" -> followUp?"给出远门的人留一格写归期":"试排皮框边上的枫叶纹";
            case "s14" -> followUp?"请街坊给门牌上的巷名挑个字":"擦干净那块空白门牌";
            case "s20" -> followUp?"约人去暮钟堂看窗边的夕照":"沿着花窗旧样描一遍弧线";
            case "s21" -> followUp?"给守晚钟的人留一片果木熏肉":"选一截淡香的果木试火";
            case "s22" -> followUp?"问书院有没有画着麦田的旧图":"拓下石头背面的麦穗纹";
            case "s23" -> followUp?"给雾里赶路的人画张认灯的小图":"把门廊的风灯擦亮";
            case "s24" -> followUp?"去钟楼打听晚钟后借书的人":"把旧借阅卡按纸色分好";
            case "flag" -> followUp?"请人看看旗角那道白线像不像水路":"摊开旧船帆比比下一面旗的颜色";
            case "sheep" -> followUp?"带锦书看看小云最爱晒太阳的地方":"把小云的灰毛和白羊毛分开";
            case "ward" -> followUp?"问问这一班守渡人记不记得蓝羽的主人":"给值勤簿里夹着的蓝羽留个记号";
            case "smith" -> followUp?"给守渡队的旧锅描一张修补图":"把船上带来的旧锅擦一擦";
            case "armor" -> followUp?"问值勤人认不认得靴底的小星":"照着旧木桶量一量弧度";
            case "cleric" -> followUp?"问邻居那次水涨到了哪级台阶":"按瓶子的色泽重排药架";
            case "fletch" -> followUp?"去问知微值勤簿里还夹着那根蓝羽吗":"把渡口的蓝羽按深浅排一排";
            case "linxi" -> followUp?"把引路星标在南桥的灯图边上":"数一数南桥雾里能看见的桥钉";
            case "vera" -> followUp?"用水痕和桥灯比对画图人坐过的地方":"把桥边那半幅星图摊平";
            case "suli" -> followUp?"问回城的人更爱热茶还是桂花饼":"试试用松饼篮给茶杯保温";
            case "mia" -> followUp?"给晚归的人留一张茶馆的座位图":"翻翻委托簿里留着茶印的那一页";
            case "barton" -> followUp?"请人听听新铃声隔着风能传多远":"听一听风箱里有没有杂音";
            case "allen" -> followUp?"和巴顿商量更醒耳的开场铃声":"看看台边还缺不缺歇脚的位置";
            default -> person.wish();
        };
    }
}
